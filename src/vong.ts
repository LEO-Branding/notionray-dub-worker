// The poll loop. Invariant: every task engaged in a round ends in exactly one of `xong`, `loi`
// or a deliberate drop — and no exception ever leaves motVong. The two drops are (a) `nhan`
// throwing after its retries (the claim may have landed server-side; we cannot know) and
// (b) `xong` failing with a 5xx (the result is lost; the task stays dang_chay). Both lean on the
// server's TTL sweep to release the task; a 4xx from `xong` is reported through `loi` instead.
import { LoiDich } from './dich/openai.js'
import { LOAI_TASK, LoiKhach, type AgentTask, type Khach, type KetQuaTask } from './khach.js'
import { LoiGom } from './longTieng/gomFile.js'
import { LoiTts } from './longTieng/tts.js'

// `bo_qua` and `ranh` both make chayMai sleep a poll interval; only `da_lam` polls again at once.
export type KetQuaVong = 'ranh' | 'da_lam' | 'bo_qua'

export interface MotVongDeps {
  khach: Khach
  chay: (t: AgentTask) => Promise<KetQuaTask>
  log: (s: string) => void
  loaiHieu?: ReadonlySet<string>
}

export interface ChayMaiDeps extends MotVongDeps {
  pollMs: number
  nguDe: (ms: number) => Promise<void>
  dungKhi: () => boolean
}

const LOAI_HIEU_MAC_DINH: ReadonlySet<string> = new Set(LOAI_TASK)

const DO_DAI_THONG_BAO_TOI_DA = 200
const SO_DONG_STDERR_LOG = 5
const SO_TANG_CAUSE_TOI_DA = 3
const THONG_BAO_LENH_LOI = 'ffmpeg/ffprobe/yt-dlp lỗi — xem log worker'
const THONG_BAO_NOI_BO = 'Worker lỗi nội bộ — xem log worker'

// Follows `cause` a few levels down: a network failure from khach.ts is `LoiKhach` → `fetch
// failed` → `connect ECONNREFUSED …`, and only the innermost says what actually happened.
function laThongDiep(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const phan = [err.message]
  let cause: unknown = err.cause
  for (let k = 0; k < SO_TANG_CAUSE_TOI_DA && cause instanceof Error; k++) {
    phan.push(cause.message)
    cause = cause.cause
  }
  return phan.join(' ← ')
}

// The message of these classes is written for the page (fixed Vietnamese lines, no paths); any
// other error is treated as internal and its text never leaves the worker log.
function laLoiCuaWorker(err: unknown): err is Error {
  return err instanceof LoiKhach || err instanceof LoiDich || err instanceof LoiTts || err instanceof LoiGom
}

interface LoiLenhNgoai {
  shortMessage: string
  stderr?: unknown
}

// execa errors carry the full argv plus the child's stderr in `message` — the page must not
// get that (paths, upstream text), only the worker log does.
function laLoiLenhNgoai(err: unknown): err is LoiLenhNgoai {
  return typeof err === 'object' && err !== null && 'shortMessage' in err && typeof err.shortMessage === 'string'
}

function thongBaoChoTrang(err: unknown, log: (s: string) => void, id: string): string {
  if (laLoiLenhNgoai(err)) {
    const stderr = typeof err.stderr === 'string' ? err.stderr : ''
    const duoi = stderr.split(/\r?\n/).filter((d) => d.trim() !== '').slice(-SO_DONG_STDERR_LOG).join(' | ')
    log(`task ${id} lệnh ngoài lỗi: ${err.shortMessage}${duoi !== '' ? ` — ${duoi}` : ''}`)
    return `Worker lỗi: ${THONG_BAO_LENH_LOI}`
  }
  if (laLoiCuaWorker(err)) return `Worker lỗi: ${err.message.slice(0, DO_DAI_THONG_BAO_TOI_DA)}`
  // Raw messages name absolute cache/temp paths (ffprobe, EACCES from the cache dir, mkdtemp);
  // the stack is the only place the origin survives, so it goes to the log in full.
  log(`task ${id} lỗi nội bộ: ${err instanceof Error ? (err.stack ?? laThongDiep(err)) : String(err)}`)
  return THONG_BAO_NOI_BO
}

// `khach.loi` itself can throw (e.g. LoiKhach after exhausted retries) — this is the one path
// that reports a *failure*, so it must never let its own failure escape and mask the original one.
async function baoLoiAnToan(khach: Khach, log: (s: string) => void, id: string, thongBao: string): Promise<void> {
  log(`task ${id} lỗi: ${thongBao}`)
  try {
    await khach.loi(id, thongBao)
  } catch (err) {
    log(`motVong: báo lỗi task ${id} thất bại — ${laThongDiep(err)}`)
  }
}

export async function motVong(d: MotVongDeps): Promise<KetQuaVong> {
  const loaiHieu = d.loaiHieu ?? LOAI_HIEU_MAC_DINH

  let tasks: AgentTask[]
  try {
    tasks = await d.khach.layTasksCho()
  } catch (err) {
    // Nothing was claimed yet — equivalent to finding no work this round.
    d.log(`motVong: lấy task lỗi — ${laThongDiep(err)}`)
    return 'ranh'
  }

  const task = tasks.find((t) => loaiHieu.has(t.loai))
  if (task === undefined) return 'ranh'

  try {
    const ketQuaNhan = await d.khach.nhan(task.id)
    if (ketQuaNhan === 'da_nhan') {
      d.log(`task ${task.id} đã bị nhận bởi worker khác — bỏ qua`)
      return 'bo_qua'
    }
  } catch (err) {
    // Claim state is unknown. This must sleep before the next poll: a 4xx here is not retried
    // inside khach, and the task is still `cho`, so `da_lam` would re-claim the same task in a
    // hot loop (two requests + two log lines every few ms) for as long as the 4xx lasts.
    d.log(`motVong: nhận task ${task.id} lỗi — ${laThongDiep(err)}`)
    return 'bo_qua'
  }

  let ketQua: KetQuaTask
  try {
    ketQua = await d.chay(task)
  } catch (err) {
    await baoLoiAnToan(d.khach, d.log, task.id, thongBaoChoTrang(err, d.log, task.id))
    return 'da_lam'
  }

  if ('thongBao' in ketQua) {
    await baoLoiAnToan(d.khach, d.log, task.id, ketQua.thongBao)
    return 'da_lam'
  }

  try {
    const ketQuaXong = await d.khach.xong(task.id, ketQua.markdown)
    if (ketQuaXong === 'sai_trang_thai') {
      d.log(`task ${task.id} đã xong trước đó`)
    } else if (ketQuaXong === 'trang_da_xoa') {
      d.log(`task ${task.id}: trang đã bị xoá — bỏ kết quả`)
    }
  } catch (err) {
    d.log(`motVong: báo xong task ${task.id} lỗi — ${laThongDiep(err)}`)
    // A 4xx from `xong` will not succeed on retry; without a /loi the task would sit in
    // dang_chay until the server's TTL sweep, with no hint on the page why.
    if (err instanceof LoiKhach && err.status !== null && err.status >= 400 && err.status < 500) {
      await baoLoiAnToan(d.khach, d.log, task.id, `Không ghi được kết quả — NotionRay trả về ${err.status} ${err.ma ?? ''}`.trim())
    }
  }
  return 'da_lam'
}

export async function chayMai(d: ChayMaiDeps): Promise<void> {
  while (!d.dungKhi()) {
    let ketQua: KetQuaVong
    try {
      ketQua = await motVong(d)
    } catch (err) {
      // motVong already swallows its own errors — this is only a backstop so a future change
      // there can never turn a poll-loop iteration into an unhandled rejection.
      d.log(`chayMai: lỗi ngoài dự kiến — ${laThongDiep(err)}`)
      ketQua = 'ranh'
    }
    if (ketQua !== 'da_lam') await d.nguDe(d.pollMs)
  }
}
