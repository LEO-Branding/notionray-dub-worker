import { createHash } from 'node:crypto'
import type { Cache } from '../cache/tepCache.js'
import { LoiDich, PHIEN_BAN_PROMPT, type NguCanhDich } from '../dich/openai.js'
import type { AgentTask, KetQuaTask } from '../khach.js'
import { sinhBang, type Doan } from '../bang.js'
import { laCaptionsCache, type CaptionsCache } from './khoPhuDe.js'
import { locNhieu, gopCau, kepChong, tachCau, toiDaAmTiet } from './tienXuLy.js'
import type { KetQuaPhuDe } from './ytdlp.js'

const RE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/

// `hashGoc` gates reuse: only the same merged source lines translated by the same chat model and
// prompt version may reuse `viet` — switching OPENAI_CHAT_MODEL or the prompt must not keep
// serving the old output.
interface TranslationCache {
  hashGoc: string
  viet: string[]
}

function laTranslationCache(u: unknown): u is TranslationCache {
  if (typeof u !== 'object' || u === null) return false
  const t = u as Record<string, unknown>
  return typeof t['hashGoc'] === 'string' && Array.isArray(t['viet']) && t['viet'].every((x) => typeof x === 'string')
}

export interface ChayPhuDeDeps {
  cache: Cache
  layPhuDe: (videoId: string) => Promise<KetQuaPhuDe>
  dich: (cau: string[], nguCanh: NguCanhDich) => Promise<string[]>
  log: (s: string) => void
  // Part of the translation cache key; defaults to '' so callers that inject a fixed `dich` need not care.
  chatModel?: string
}

function laThongDiep(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function hashGocCua(goc: string[], model: string): string {
  return createHash('sha256').update(JSON.stringify({ model, goc, phienBanPrompt: PHIEN_BAN_PROMPT }), 'utf8').digest('hex')
}

export async function chayPhuDe(task: AgentTask, d: ChayPhuDeDeps): Promise<KetQuaTask> {
  const videoId = task.duLieu?.['videoId']
  if (typeof videoId !== 'string' || !RE_VIDEO_ID.test(videoId)) {
    return { thongBao: 'Task thiếu videoId' }
  }

  let phuDe: CaptionsCache
  const capCache = await d.cache.docJson(videoId, 'captions', laCaptionsCache)
  if (capCache !== null) {
    phuDe = capCache
    d.log(`nguồn phụ đề: cache (${phuDe.nguon})`)
  } else {
    const ketQua = await d.layPhuDe(videoId)
    if ('loi' in ketQua) {
      if (ketQua.loi === 'khong_co_phu_de') return { thongBao: 'Video không có phụ đề' }
      return { thongBao: `Không lấy được phụ đề: ${ketQua.chiTiet} — kiểm tra cookie YouTube trên PC` }
    }
    phuDe = { doan: ketQua.doan, nguon: ketQua.nguon, tu: ketQua.tu, ...(ketQua.tieuDe !== undefined ? { tieuDe: ketQua.tieuDe } : {}) }
    await d.cache.ghiJson(videoId, 'captions', phuDe)
    d.log(`nguồn phụ đề: ${phuDe.nguon}`)
  }
  const raw = phuDe.doan

  const filtered = kepChong(locNhieu(raw))
  const tach = tachCau(filtered)
  const merged = kepChong(gopCau(tach))
  d.log(`số dòng: ${raw.length} → ${filtered.length} → ${tach.length} → ${merged.length}`)
  if (merged.length === 0) return { thongBao: 'Video không có phụ đề' }

  const goc = merged.map((m) => m.text)
  const hashGoc = hashGocCua(goc, d.chatModel ?? '')

  let viet: string[]
  const dichCache = await d.cache.docJson(videoId, 'translation', laTranslationCache)
  if (dichCache !== null && dichCache.hashGoc === hashGoc) {
    viet = dichCache.viet
    d.log('dịch: cache')
  } else {
    try {
      viet = await d.dich(goc, { toiDa: toiDaAmTiet(merged), ...(phuDe.tieuDe !== undefined ? { tieuDe: phuDe.tieuDe } : {}) })
    } catch (err) {
      if (err instanceof LoiDich) {
        // The page gets the fixed message; the upstream error text only exists in `cause`.
        if (err.cause !== undefined) d.log(`dịch: ${err.message} — ${laThongDiep(err.cause)}`)
        return { thongBao: err.message }
      }
      throw err
    }
    // Defensive — dichTatCa already guards this, but a caller-supplied `dich` might not.
    if (viet.length !== goc.length) return { thongBao: 'Dịch lệch số dòng — thử lại sau' }
    await d.cache.ghiJson(videoId, 'translation', { hashGoc, viet } satisfies TranslationCache)
    d.log('dịch: openai')
  }

  const doan: Doan[] = merged.map((m, i) => ({
    i,
    batDauMs: m.startMs,
    ketThucMs: m.startMs + m.durMs,
    goc: m.text,
    viet: viet[i] ?? '',
  }))

  return { markdown: sinhBang(doan) }
}
