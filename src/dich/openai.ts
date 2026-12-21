import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'

export interface KhachChat {
  // Provider name and key variable as the user sees them in /loi messages.
  ten: string
  bienKhoa: string
  taoJson(system: string, user: string, schema: object): Promise<string>
}

export class LoiDich extends Error {
  constructor(message: string, tuyChon?: { cause: unknown }) {
    super(message, tuyChon)
    this.name = 'LoiDich'
  }
}

// The one LoiDich the batch layer can recover from by splitting; everything else is final.
export class LoiDichSaiDinhDang extends LoiDich {
  constructor(ten: string, lyDo: string) {
    super(`${ten} trả về sai định dạng — xem log worker`, { cause: new Error(lyDo) })
    this.name = 'LoiDichSaiDinhDang'
  }
}

// English instructions, Vietnamese-bound data kept separate in the user message — mixing
// labels with the data being translated makes the model translate the labels too.
// Lines are sent and returned WITH their index: a multi-sentence line that the model insists on
// splitting comes back as several items sharing one `i`, which phanTich re-joins — a plain
// string[] gave no way to tell "split" from "misaligned" and failed whole tasks on auto-captions.
// The lines are dubbed into the speaker's time slot, so each carries a syllable budget (`toiDa`)
// from that slot; the previous lines (`truoc`) and the title keep terms and tone consistent
// across batches. Bump PHIEN_BAN_PROMPT on any change here: it is part of the translation cache key.
export const PHIEN_BAN_PROMPT = 2
export const HE_THONG =
  'You translate English subtitle lines into natural Vietnamese with full diacritics, to be dubbed over the video. ' +
  'Input is JSON {"cau": [{"i": number, "en": string, "toiDa"?: number}], "truoc"?: [{"en": string, "vi": string}], "tieuDe"?: string}. ' +
  'Return JSON {"dich": [{"i": number, "vi": string}]} with exactly one item per `cau` line, same `i`, same order. ' +
  'Translate each line as ONE unit even if it holds several sentences; never merge lines, never add or drop items. ' +
  '`toiDa` is the number of Vietnamese syllables that fit the time the speaker takes for that line: stay within it while keeping the meaning, ' +
  'prefer short everyday words, drop filler. It is a target, not a hard limit. ' +
  '`truoc` holds the lines just before this batch with their translations: context only, never translate or return them, but keep names, terms and tone consistent with them. ' +
  '`tieuDe` is the video title, context only.'

export interface CauTruoc {
  en: string
  vi: string
}

export interface NguCanhDich {
  // Aligned with the lines by position; a missing entry sends that line without a budget.
  toiDa?: readonly number[]
  tieuDe?: string
}

export interface NguCanhLo extends NguCanhDich {
  truoc?: readonly CauTruoc[]
}

// Same as the extension: the last three lines are enough for terms and tone, and more would only
// grow every request.
const SO_CAU_TRUOC = 3

export const SCHEMA = {
  type: 'object',
  properties: {
    dich: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'integer' }, vi: { type: 'string' } },
        required: ['i', 'vi'],
        additionalProperties: false,
      },
    },
  },
  required: ['dich'],
  additionalProperties: false,
}

const SO_LAN_TOI_DA = 3
// Between-attempt delays for the "3 attempts total" retry policy — same shape as khach.ts, longer sleeps.
const DO_TRE_MS = [2000, 4000]
const SO_CAU_TOI_DA = 100
// A format mismatch is retried ONCE (temperature 0.2 gives the model a second chance), then the
// caller splits the batch — sending the identical input a third time never changed the answer.
const SO_LAN_SAI_DINH_DANG_TOI_DA = 2
// The SDK's own defaults (600 s timeout × 3 tries) would let ONE hung call outlive the server's
// 30-min task TTL. Retrying is this module's job, so the SDK does none of it.
const TIMEOUT_MS = 60_000

function nguDeMacDinh(ms: number): Promise<void> {
  return new Promise((giaiQuyet) => setTimeout(giaiQuyet, ms))
}

export function taoKhachChatOpenai(apiKey: string, model: string): KhachChat {
  const ten = 'OpenAI'
  const client = new OpenAI({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0 })

  // A refusal or a length-truncated reply would otherwise come back as an unparsable string,
  // be retried 3 times with the identical request, and end as "quá tải" — so they are named here.
  async function taoJson(system: string, user: string, schema: object): Promise<string> {
    const res = await client.chat.completions.create({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'dich', strict: true, schema: schema as Record<string, unknown> },
      },
    })
    const lua = res.choices[0]
    if (lua === undefined) throw new LoiDich(`${ten} trả về rỗng — xem log worker`, { cause: new Error('choices rỗng') })
    if (lua.message.refusal !== null && lua.message.refusal !== undefined) {
      throw new LoiDich(`${ten} từ chối dịch nội dung này`, { cause: new Error(`refusal: ${lua.message.refusal}`) })
    }
    if (lua.finish_reason === 'length') {
      throw new LoiDich(`${ten} trả về bị cắt vì quá dài — xem log worker`, { cause: new Error('finish_reason=length') })
    }
    return lua.message.content ?? ''
  }

  return { ten, bienKhoa: 'OPENAI_API_KEY', taoJson }
}

// 429, 5xx and connection failures (timeout, DNS, a dropped Wi-Fi) are transient — same backoff
// as a count/format mismatch. Anything else (4xx, auth failure, ...) will not succeed on retry,
// so it surfaces immediately.
function layStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null
  const status = (err as { status?: unknown }).status
  return typeof status === 'number' ? status : null
}

// The global fetch (undici) reports a dropped connection as `TypeError: fetch failed` with the
// socket error as `cause`, and an `AbortSignal.timeout` as a DOMException named TimeoutError
// (AbortError when the signal was aborted by hand) — none carries a status. Only network-shaped
// causes count; a TypeError from our own code or a TLS/cert failure is not something a retry
// fixes. The list covers connect, route, DNS and socket drops plus undici's own timeouts.
const MA_LOI_MANG = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH',
  'ENOTFOUND', 'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])

function laLoiMangFetch(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true
  if (!(err instanceof TypeError)) return false
  const cause = (err as { cause?: unknown }).cause
  if (typeof cause !== 'object' || cause === null) return false
  const code = (cause as { code?: unknown }).code
  return typeof code === 'string' && MA_LOI_MANG.has(code)
}

// OpenAI reports an empty balance as a 429 (`insufficient_quota`), DeepSeek as 402, Anthropic as
// `billing_error`. Retrying any of them only burns the backoff and ends as a misleading "quá tải".
export function laLoiHetCredit(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const { code, type } = err as { code?: unknown; type?: unknown }
  return layStatus(err) === 402 || code === 'insufficient_quota' || type === 'insufficient_quota' || type === 'billing_error'
}

export function laLoiTamThoi(err: unknown): boolean {
  if (laLoiHetCredit(err)) return false
  if (laLoiMangFetch(err)) return true
  if (err instanceof OpenAI.APIConnectionError || err instanceof Anthropic.APIConnectionError) return true
  const status = layStatus(err)
  return status !== null && (status === 429 || status >= 500)
}

// The message ends up on the user's page via /loi, so it is a fixed Vietnamese line keyed by
// status — never the upstream English text (which can also echo request details). The raw error
// rides along as `cause` for the worker log.
function bocLoi(err: unknown, k: KhachChat): LoiDich {
  if (err instanceof LoiDich) return err
  const status = layStatus(err)
  let thongBao: string
  if (laLoiHetCredit(err)) thongBao = `${k.ten} hết credit — nạp thêm tiền hoặc đổi DICH_PROVIDER rồi chạy lại`
  else if (status === 401 || status === 403) thongBao = `${k.ten} từ chối khoá API — kiểm tra ${k.bienKhoa}`
  else if (status === 400) thongBao = `${k.ten} từ chối yêu cầu (400)`
  else thongBao = `${k.ten} lỗi ${status ?? 'mạng'} — xem log worker`
  return new LoiDich(thongBao, { cause: err })
}

type KetQuaPhanTich = { dich: string[] } | { lyDo: string }

function laMucDich(u: unknown): u is { i: number; vi: string } {
  if (typeof u !== 'object' || u === null) return false
  const m = u as { i?: unknown; vi?: unknown }
  return typeof m.i === 'number' && Number.isInteger(m.i) && typeof m.vi === 'string'
}

// A mismatch is data (so the caller can retry or split) and names WHY, because after the last
// attempt that reason is the only trace left in the worker log; never throws. Several items with
// the same `i` (the model split a multi-sentence line) are joined back in order; a missing or
// out-of-range `i` is a real misalignment.
export function phanTich(noiDung: string, soCau: number): KetQuaPhanTich {
  const dau = noiDung.slice(0, 200)
  let du: unknown
  try {
    du = JSON.parse(noiDung)
  } catch {
    return { lyDo: `không phải JSON: ${dau}` }
  }
  if (typeof du !== 'object' || du === null) return { lyDo: `không phải object: ${dau}` }
  const dich = (du as { dich?: unknown }).dich
  if (!Array.isArray(dich)) return { lyDo: `thiếu mảng dich: ${dau}` }
  if (!dich.every(laMucDich)) return { lyDo: `phần tử không phải {i, vi}: ${dau}` }
  const theoI = new Map<number, string[]>()
  for (const m of dich) {
    if (m.i < 0 || m.i >= soCau) return { lyDo: `i=${m.i} ngoài 0..${soCau - 1}` }
    const cu = theoI.get(m.i)
    if (cu === undefined) theoI.set(m.i, [m.vi])
    else cu.push(m.vi)
  }
  const thieu: number[] = []
  const ketQua: string[] = []
  for (let i = 0; i < soCau; i++) {
    const phan = theoI.get(i)
    if (phan === undefined) {
      thieu.push(i)
      continue
    }
    ketQua.push(phan.join(' ').replace(/\s+/g, ' ').trim())
  }
  if (thieu.length > 0) return { lyDo: `nhận ${dich.length} mục, thiếu i=${thieu.slice(0, 5).join(',')}${thieu.length > 5 ? '…' : ''} (cần ${soCau})` }
  return { dich: ketQua }
}

export async function dichBatch(
  cau: string[],
  k: KhachChat,
  nguDe: (ms: number) => Promise<void> = nguDeMacDinh,
  nguCanh: NguCanhLo = {},
): Promise<string[]> {
  if (cau.length > SO_CAU_TOI_DA) {
    throw new Error(`dichBatch: tối đa ${SO_CAU_TOI_DA} câu mỗi lần gọi (nhận ${cau.length})`)
  }
  if (cau.length === 0) return []

  const user = JSON.stringify({
    n: cau.length,
    cau: cau.map((en, i) => {
      const toiDa = nguCanh.toiDa?.[i]
      return toiDa === undefined ? { i, en } : { i, en, toiDa }
    }),
    ...(nguCanh.truoc !== undefined && nguCanh.truoc.length > 0 ? { truoc: nguCanh.truoc } : {}),
    ...(nguCanh.tieuDe !== undefined ? { tieuDe: nguCanh.tieuDe } : {}),
  })
  const thongBaoQuaTai = `${k.ten} quá tải sau ${SO_LAN_TOI_DA} lần — thử lại sau`

  let soSaiDinhDang = 0
  for (let lan = 0; lan < SO_LAN_TOI_DA; lan++) {
    const laLanCuoi = lan === SO_LAN_TOI_DA - 1
    const tre = DO_TRE_MS[lan] ?? 0
    let noiDung: string
    try {
      noiDung = await k.taoJson(HE_THONG, user, SCHEMA)
    } catch (err) {
      if (!laLoiTamThoi(err)) throw bocLoi(err, k)
      if (laLanCuoi) throw new LoiDich(thongBaoQuaTai, { cause: err })
      await nguDe(tre)
      continue
    }

    const ketQua = phanTich(noiDung, cau.length)
    if ('dich' in ketQua) return ketQua.dich
    soSaiDinhDang++
    if (laLanCuoi || soSaiDinhDang >= SO_LAN_SAI_DINH_DANG_TOI_DA) throw new LoiDichSaiDinhDang(k.ten, ketQua.lyDo)
    await nguDe(tre)
  }

  // Unreachable: the loop above always returns or throws within SO_LAN_TOI_DA iterations;
  // this only satisfies TS's control-flow analysis for the function's return type.
  throw new LoiDich(thongBaoQuaTai)
}

function cauTruoc(en: readonly string[], vi: readonly string[], truoc: readonly CauTruoc[] = []): CauTruoc[] {
  return [...truoc, ...en.map((e, i) => ({ en: e, vi: vi[i] ?? '' }))].slice(-SO_CAU_TRUOC)
}

// A batch the model keeps misaligning is split in half, down to single lines — a 50-line batch
// with one troublesome line costs a few extra calls instead of the whole task. A single line that
// still comes back misaligned is a final error (the log has the reason). The second half's
// context is the first half's result, the same as for the next batch.
async function dichLoCoTach(
  lo: string[],
  k: KhachChat,
  nguDe: ((ms: number) => Promise<void>) | undefined,
  log: (s: string) => void,
  nguCanh: NguCanhLo,
): Promise<string[]> {
  try {
    return await dichBatch(lo, k, nguDe, nguCanh)
  } catch (err) {
    if (!(err instanceof LoiDichSaiDinhDang) || lo.length === 1) throw err
    const giua = Math.ceil(lo.length / 2)
    log(`dịch: lô ${lo.length} dòng sai định dạng (${err.cause instanceof Error ? err.cause.message : ''}) — tách ${giua} + ${lo.length - giua}`)
    const loDau = lo.slice(0, giua)
    const dau = await dichLoCoTach(loDau, k, nguDe, log, { ...nguCanh, toiDa: nguCanh.toiDa?.slice(0, giua) })
    const truoc = cauTruoc(loDau, dau, nguCanh.truoc)
    const cuoi = await dichLoCoTach(lo.slice(giua), k, nguDe, log, { ...nguCanh, toiDa: nguCanh.toiDa?.slice(giua), truoc })
    return [...dau, ...cuoi]
  }
}

export async function dichTatCa(
  cau: string[],
  k: KhachChat,
  kichThuoc = 50,
  nguDe?: (ms: number) => Promise<void>,
  log: (s: string) => void = () => undefined,
  nguCanh: NguCanhDich = {},
): Promise<string[]> {
  if (cau.length === 0) return []
  // Budgets are sliced per batch by position; a short array would shift every later budget.
  if (nguCanh.toiDa !== undefined && nguCanh.toiDa.length !== cau.length) {
    throw new Error(`dichTatCa: toiDa có ${nguCanh.toiDa.length} mục, cau có ${cau.length}`)
  }
  const ketQua: string[] = []
  for (let i = 0; i < cau.length; i += kichThuoc) {
    const lo = cau.slice(i, i + kichThuoc)
    const truoc = cauTruoc(cau.slice(0, i), ketQua)
    ketQua.push(...(await dichLoCoTach(lo, k, nguDe, log, { ...nguCanh, toiDa: nguCanh.toiDa?.slice(i, i + kichThuoc), truoc })))
  }
  return ketQua
}
