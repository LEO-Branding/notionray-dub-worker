import type { Cache } from '../cache/tepCache.js'
import type { DoanTho, KetQuaPhuDe, Tu } from './ytdlp.js'

// What the `captions` cache slot holds — the RAW segments from layPhuDe, before locNhieu/gopCau,
// so a later change to the filtering/merge rules re-derives the table without re-running yt-dlp.
// `tu` is absent on entries written before word timings existed; the dub side re-fetches once.
export interface CaptionsCache {
  doan: DoanTho[]
  nguon: 'thu_cong' | 'tu_dong'
  tu?: Tu[]
  tieuDe?: string
}

function laDoanTho(u: unknown): u is DoanTho {
  if (typeof u !== 'object' || u === null) return false
  const d = u as Record<string, unknown>
  return typeof d['text'] === 'string' && typeof d['startMs'] === 'number' && typeof d['durMs'] === 'number'
}

function laTu(u: unknown): u is Tu {
  if (typeof u !== 'object' || u === null) return false
  const t = u as Record<string, unknown>
  const { startMs, endMs } = t
  return typeof t['text'] === 'string' && typeof startMs === 'number' && typeof endMs === 'number' &&
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
}

// The clause split reads pauses between neighbours, so the list must be in start order.
function laDanhSachTu(u: unknown): u is Tu[] {
  return Array.isArray(u) && u.every((t, k) => laTu(t) && (k === 0 || (u[k - 1] as Tu).startMs <= t.startMs))
}

export function laCaptionsCache(u: unknown): u is CaptionsCache {
  if (typeof u !== 'object' || u === null) return false
  const c = u as Record<string, unknown>
  if (!(Array.isArray(c['doan']) && c['doan'].every(laDoanTho) && (c['nguon'] === 'thu_cong' || c['nguon'] === 'tu_dong'))) return false
  if (c['tu'] !== undefined && !laDanhSachTu(c['tu'])) return false
  return c['tieuDe'] === undefined || typeof c['tieuDe'] === 'string'
}

export interface LayTuDeps {
  cache: Cache
  layPhuDe: (videoId: string) => Promise<KetQuaPhuDe>
  log: (s: string) => void
}

// Word timings for the clause split. An entry written before they existed (no `tu`) is filled by
// a fresh yt-dlp run; a failed run only means whole-row dubbing, never a failed task (a cache
// read/write error still fails it, like everywhere else). A transient failure is retried on the
// next dub; a video with no captions left stores `tu: []` so it is not fetched again.
export async function layTuChoLongTieng(videoId: string, d: LayTuDeps): Promise<readonly Tu[] | null> {
  const cu = await d.cache.docJson(videoId, 'captions', laCaptionsCache)
  if (cu?.tu !== undefined) return cu.tu
  let moi: KetQuaPhuDe
  try {
    moi = await d.layPhuDe(videoId)
  } catch (err) {
    d.log(`mệnh đề: không lấy lại được word timing — đọc cả dòng (${err instanceof Error ? err.message : String(err)})`)
    return null
  }
  if ('loi' in moi) {
    d.log(`mệnh đề: không lấy lại được word timing — đọc cả dòng (${moi.loi === 'ytdlp' ? moi.chiTiet : moi.loi})`)
    if (moi.loi === 'khong_co_phu_de' && cu !== null) await d.cache.ghiJson(videoId, 'captions', { ...cu, tu: [] } satisfies CaptionsCache)
    return null
  }
  // Only `tu`/`tieuDe` are added to an existing entry: its `doan` produced the table on the page,
  // and a fresh fetch may differ from it.
  const ghi: CaptionsCache = cu !== null
    ? { ...cu, tu: moi.tu, ...(cu.tieuDe === undefined && moi.tieuDe !== undefined ? { tieuDe: moi.tieuDe } : {}) }
    : { doan: moi.doan, nguon: moi.nguon, tu: moi.tu, ...(moi.tieuDe !== undefined ? { tieuDe: moi.tieuDe } : {}) }
  await d.cache.ghiJson(videoId, 'captions', ghi)
  return moi.tu
}
