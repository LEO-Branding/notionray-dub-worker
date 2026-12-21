import OpenAI from 'openai'
import type { Doan } from '../bang.js'
import { hashTts, type Cache } from '../cache/tepCache.js'
import { laLoiHetCredit, laLoiTamThoi } from '../dich/openai.js'
import type { DinhDangClip } from './amThanh.js'

export interface ClipTho {
  du: Uint8Array
  dinhDang: DinhDangClip
}

export interface KhachTts {
  doc(text: string, giong: string): Promise<ClipTho>
}

export type NhaCungCapTts = 'openai' | 'local'

// The one place that turns a voice name into a provider. Everything that must agree on it —
// which client runs, the cache key's model slot, the page's service name, the cost estimate —
// asks here, so they cannot drift apart. Not a validity check: chayLongTieng's kiemTraGiong
// rejects unknown names before any of those callers see them.
export function nhaCungCapTts(giong: string): NhaCungCapTts {
  return giong.startsWith('local:') ? 'local' : 'openai'
}

export class LoiTts extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LoiTts'
  }
}

// Same reasoning as dich/openai.ts: the SDK's 600 s × 3 defaults would let one hung call pin the
// worker for half an hour; retrying is goiKhachCoRetry's job. Audio is slower than a chat reply.
const TIMEOUT_MS = 120_000

export function taoKhachTtsOpenai(apiKey: string, model: string): KhachTts {
  const client = new OpenAI({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0 })

  async function doc(text: string, giong: string): Promise<ClipTho> {
    const res = await client.audio.speech.create({ model, voice: giong, input: text, response_format: 'aac' })
    const bytes = new Uint8Array(await res.arrayBuffer())
    // A 2xx with no body would otherwise fail inside the ffmpeg remux and be blamed on the disk.
    if (bytes.byteLength === 0) throw new Error('OpenAI TTS trả về 0 byte')
    return { du: bytes, dinhDang: 'aac' }
  }

  return { doc }
}

interface SinhTtsDeps {
  cache: Cache
  videoId: string
  model: string
  khach: KhachTts
  ghiTep: (p: string, du: Uint8Array, dinhDang: DinhDangClip) => Promise<void>
  nguDe?: (ms: number) => Promise<void>
  dongThoi?: number
  log?: (s: string) => void
}

// Between-attempt delays for the "5 attempts total" per-item retry policy (mirrors dich/openai.ts's
// pattern, longer because TTS billing makes a mid-video abort expensive).
const DO_TRE_MS = [2000, 5000, 10000, 30000]
const SO_LAN_TOI_DA = 5
const SO_FAIL_LIEN_TIEP_TOI_DA = 3

function nguDeMacDinh(ms: number): Promise<void> {
  return new Promise((giaiQuyet) => setTimeout(giaiQuyet, ms))
}

// The global fetch reports a dropped connection as a bare `fetch failed` and keeps the real
// reason (ENOTFOUND, ECONNRESET, …) in `cause`; without it the log could not tell DNS from a
// reset. The OpenAI SDK folds its cause into the message already, so this only adds for undici.
function laThongDiep(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = (err as { cause?: unknown }).cause
  if (typeof cause !== 'object' || cause === null) return err.message
  const { code, message } = cause as { code?: unknown; message?: unknown }
  const chiTiet = [typeof code === 'string' ? code : null, typeof message === 'string' && message !== '' ? message : null].filter((x) => x !== null).join(' ')
  return chiTiet === '' ? err.message : `${err.message} (cause: ${chiTiet})`
}

function layStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null
  const status = (err as { status?: unknown }).status
  return typeof status === 'number' ? status : null
}

const MA_LOI_TEP = new Set(['ENOENT', 'EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'EIO', 'EISDIR', 'ENOTDIR', 'EMFILE', 'EBUSY'])

// fs errors carry a Node `code`; a failed ffmpeg run (LoiLenh / execa) carries `shortMessage`.
function laLoiTep(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const { code, shortMessage } = err as { code?: unknown; shortMessage?: unknown }
  return (typeof code === 'string' && MA_LOI_TEP.has(code)) || typeof shortMessage === 'string'
}

// The page gets ONE fixed Vietnamese line for the whole run, keyed by the most actionable cause
// seen: a rejected key beats an empty balance beats a disk/ffmpeg problem beats any other
// upstream status beats "overloaded" (429/5xx exhausted) — "try again later" must never be the
// answer to a bad key or an unpaid account.
type LoaiLoi = 'khoa' | 'het_credit' | 'tep' | 'khac' | 'qua_tai'

// Whitelist for error codes: only short machine-style tokens (letters, digits, `_.-`, ≤ 40
// chars, e.g. `local_loi`) reach the page; anything with spaces or other punctuation, or longer,
// does not — free upstream text must never be shown verbatim.
const MA_HOP_LE = /^[A-Za-z0-9_.-]{1,40}$/

export function laMaHopLe(ma: string): boolean {
  return MA_HOP_LE.test(ma)
}

function layMa(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null
  const ma = (err as { ma?: unknown }).ma
  return typeof ma === 'string' && laMaHopLe(ma) ? ma : null
}

// `chiTiet` is what the fixed page line shows after "lỗi": the HTTP status when there is one,
// else the whitelisted error code (`err.ma`, a worker token such as `local_loi`), else
// "mạng" — the only errors left by then have neither, i.e. something threw
// outside any HTTP reply.
function phanLoai(err: unknown): { loai: LoaiLoi; chiTiet: string | null } {
  const status = layStatus(err)
  if (status === 401 || status === 403) return { loai: 'khoa', chiTiet: String(status) }
  if (laLoiHetCredit(err)) return { loai: 'het_credit', chiTiet: null }
  if (laLoiTep(err)) return { loai: 'tep', chiTiet: null }
  if (laLoiTamThoi(err)) return { loai: 'qua_tai', chiTiet: status === null ? null : String(status) }
  return { loai: 'khac', chiTiet: status === null ? layMa(err) : String(status) }
}

const THU_TU_UU_TIEN: readonly LoaiLoi[] = ['khoa', 'het_credit', 'tep', 'khac', 'qua_tai']

async function goiKhachCoRetry(khach: KhachTts, text: string, giong: string, nguDe: (ms: number) => Promise<void>): Promise<ClipTho> {
  for (let lan = 0; lan < SO_LAN_TOI_DA; lan++) {
    try {
      return await khach.doc(text, giong)
    } catch (err) {
      const laLanCuoi = lan === SO_LAN_TOI_DA - 1
      if (!laLoiTamThoi(err) || laLanCuoi) throw err
      await nguDe(DO_TRE_MS[lan] as number)
    }
  }
  // Unreachable: the loop above always returns or throws within SO_LAN_TOI_DA iterations;
  // this only satisfies TS's control-flow analysis for the function's return type.
  throw new Error('unreachable')
}

export async function sinhTts(doan: readonly Doan[], giong: string, d: SinhTtsDeps): Promise<{ i: number; tep: string }[]> {
  const nguDe = d.nguDe ?? nguDeMacDinh
  const laLocal = nhaCungCapTts(giong) === 'local'
  // VieNeu serves VIENEU_MAX_STREAMS=4 at once; a fifth call would only queue (or 429) there.
  const dongThoi = d.dongThoi ?? (laLocal ? 4 : 5)
  const log = d.log ?? console.warn
  // Derived from the voice, like the client the caller wired, so the page can never name one
  // service while the other one actually failed.
  const tenDichVu = laLocal ? 'TTS local' : 'OpenAI'
  // Indexed by ARRAY POSITION, not by `Doan.i` — result order must follow the input order the
  // caller measures durations in, whatever `i` values the rows carry.
  const ketQua: { i: number; tep: string }[] = new Array(doan.length)

  // Two separate counters: the breaker trips on CONSECUTIVE failures (reset by any success),
  // but the abort message reports the TOTAL number of items that ever failed in this run.
  let soFailLienTiep = 0
  let soFailTong = 0
  let dungLai = false
  const loaiDaGap = new Set<LoaiLoi>()
  let chiTietKhac: string | null = null
  let giongLocalLa = false

  // One in-flight write per hash: rows with identical text ("Okay.", "Thank you.") share the
  // cache file, and two workers both missing `coTts` would call the TTS service twice and write
  // the same target concurrently. The second row awaits the first row's promise instead.
  const dangTao = new Map<string, Promise<string>>()

  async function taoClip(hash: string, text: string): Promise<string> {
    const tep = d.cache.duongTts(d.videoId, hash)
    if (!(await d.cache.coTts(d.videoId, hash))) {
      const clip = await goiKhachCoRetry(d.khach, text, giong, nguDe)
      await d.ghiTep(tep, clip.du, clip.dinhDang)
    }
    return tep
  }

  // Everything for one item — including cache.coTts/duongTts, not just the khach.doc retry —
  // is inside this try: a raw cache error (EACCES/EIO, not the retryable-status kind) must feed
  // the same failure bookkeeping as an exhausted retry, never escape and short-circuit
  // Promise.all before the other in-flight workers get to finish.
  async function xuLyMot(pos: number): Promise<void> {
    const item = doan[pos] as Doan
    try {
      let text = item.viet.trim()
      if (text === '') {
        text = item.goc.trim()
        // A row with both cells blank (the page lets a user clear a cell) has nothing to voice;
        // sending '' upstream is a rejection (OpenAI 400) that would fail the whole run.
        if (text === '') {
          log(`sinhTts: đoạn ${item.i} trống cả hai ô, bỏ qua`)
          return
        }
        log(`sinhTts: đoạn ${item.i} không có bản dịch, dùng bản gốc`)
      }
      const hash = hashTts(d.model, giong, text)
      let p = dangTao.get(hash)
      if (p === undefined) {
        p = taoClip(hash, text)
        dangTao.set(hash, p)
      }
      ketQua[pos] = { i: item.i, tep: await p }
      soFailLienTiep = 0
    } catch (err) {
      // The page only ever sees a fixed message below — the raw cause (upstream status, ENOENT
      // from the cache dir, ...) is only recoverable from here.
      log(`sinhTts: đoạn ${item.i} lỗi — ${laThongDiep(err)}`)
      const { loai, chiTiet } = phanLoai(err)
      loaiDaGap.add(loai)
      if (loai === 'khac' && chiTietKhac === null) chiTietKhac = chiTiet
      if (layMa(err) === 'local_giong_la') giongLocalLa = true
      soFailLienTiep++
      soFailTong++
      // A rejected key or an empty balance cannot succeed for any later item, so no point in
      // waiting for the breaker.
      if (loai === 'khoa' || loai === 'het_credit' || soFailLienTiep >= SO_FAIL_LIEN_TIEP_TOI_DA) dungLai = true
    }
  }

  // Small self-balancing worker pool: each worker grabs the next unclaimed index until the
  // list is exhausted or the breaker trips — no external queue dependency needed at this size.
  let conIndex = 0
  async function worker(): Promise<void> {
    while (conIndex < doan.length && !dungLai) {
      const pos = conIndex++
      await xuLyMot(pos)
    }
  }

  const soWorker = Math.min(dongThoi, doan.length)
  await Promise.all(Array.from({ length: soWorker }, () => worker()))

  // Any failed item (not just a breaker trip) makes the batch unusable — a dub track can't
  // skip a segment — so the run is only a success when every item produced a file.
  if (soFailTong > 0) {
    const loai = THU_TU_UU_TIEN.find((l) => loaiDaGap.has(l)) as LoaiLoi
    if (loai === 'khoa') {
      throw new LoiTts(
        laLocal ? 'TTS local từ chối khoá — kiểm tra VIENEU_API_KEY' : 'OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY',
      )
    }
    if (laLocal) {
      if (giongLocalLa) throw new LoiTts('Giọng local chưa nạp được')
      // No HTTP status means the sidecar never answered (down, DNS, timeout) — the same advice as
      // a 429/503 that outlasted the retries.
      if (loai === 'qua_tai' || (loai === 'khac' && chiTietKhac === null)) throw new LoiTts('TTS local không phản hồi — kiểm container vieneu')
    }
    const tenLoi = laLocal ? tenDichVu : `${tenDichVu} TTS`
    if (loai === 'het_credit') throw new LoiTts(`${tenLoi} hết credit — nạp thêm tiền hoặc chọn giọng local`)
    if (loai === 'tep') throw new LoiTts('Không ghi được tệp âm — xem log worker')
    if (loai === 'khac') throw new LoiTts(`${tenLoi} lỗi ${chiTietKhac ?? 'mạng'} — xem log worker`)
    throw new LoiTts(`${tenLoi} quá tải sau ${soFailTong} lần — thử lại sau`)
  }

  // Skipped (blank) rows leave holes; the caller keys everything by `i`, not by position.
  return ketQua.filter((k): k is { i: number; tep: string } => k !== undefined)
}

// Provider is a property of the voice name, nothing else: the task payload stays a single
// `giong` string and the app never learns which service is behind it. Anything not `local:`
// goes to OpenAI; in the worker that is always one of OpenAI's ten because chayLongTieng's
// kiemTraGiong has already rejected everything else.
export function taoKhachTtsTheoGiong(cac: Record<NhaCungCapTts, KhachTts>): KhachTts {
  return {
    doc(text, giong) {
      return cac[nhaCungCapTts(giong)].doc(text, giong)
    },
  }
}
