import { join } from 'node:path'

export interface Json3Event {
  tStartMs?: number
  dDurationMs?: number
  segs?: { utf8: string; tOffsetMs?: number }[]
}

export interface DoanTho {
  text: string
  startMs: number
  durMs: number
}

// One json3 seg: a word on auto-captions, a whole cue on manual ones. Kept as a flat list
// beside the cues, because tachCau/gopCau re-cut cue text and would mis-assign per-cue words.
export interface Tu {
  text: string
  startMs: number
  endMs: number
}

const LA_THE = /^\[[^\]]*\]$/

// End = the next seg's start inside the same event, else the event end. A missing dDurationMs
// (seen on real files) leaves the last seg ending at its own start rather than at NaN.
export function parseTuJson3(events: Json3Event[]): Tu[] {
  const tu: Tu[] = []
  for (const e of events) {
    if (e.segs === undefined) continue
    const batDau = e.tStartMs ?? 0
    const segs = e.segs
      .map((s) => ({ text: s.utf8.replace(/\s+/g, ' ').trim(), startMs: Math.round(batDau + (s.tOffsetMs ?? 0)) }))
      .filter((s) => s.text.length > 0 && !LA_THE.test(s.text))
    segs.forEach((s, k) => {
      const sau = segs[k + 1]
      const ketThuc = sau !== undefined ? sau.startMs : e.dDurationMs !== undefined ? Math.round(batDau + e.dDurationMs) : s.startMs
      tu.push({ text: s.text, startMs: s.startMs, endMs: Math.max(s.startMs, ketThuc) })
    })
  }
  return tu.sort((a, b) => a.startMs - b.startMs)
}

// Real json3 files do omit `dDurationMs` on some events — `Math.round(undefined)` is NaN and
// would poison every timing downstream.
export function parseJson3(events: Json3Event[]): DoanTho[] {
  return events
    .map((e) => ({
      text: (e.segs ?? []).map((s) => s.utf8).join('').replace(/\s+/g, ' ').trim(),
      startMs: Math.round(e.tStartMs ?? 0),
      durMs: Math.round(e.dDurationMs ?? 0),
    }))
    .filter((d) => d.text.length > 0 && d.durMs > 0)
}

interface KetQuaChay {
  stdout: string
  stderr: string
  exitCode: number
}

export interface LayPhuDeDeps {
  cookiesPath: string | null
  chay: (cmd: string, args: string[]) => Promise<KetQuaChay>
  thuMucTam: string
  docTep: (p: string) => Promise<string | null>
  // Picking the right `<id>.en*.json3` needs a directory listing — yt-dlp names the file after
  // whichever language it actually found.
  lietKe: (thuMuc: string) => Promise<string[]>
  log?: (s: string) => void
}

export type KetQuaPhuDe =
  | { doan: DoanTho[]; nguon: 'thu_cong' | 'tu_dong'; tu: Tu[]; tieuDe?: string }
  | { loi: 'khong_co_phu_de' }
  | { loi: 'ytdlp'; chiTiet: string }

function thoatRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Both lists are FIXED, never a regex: `en.*` also matched en-de/en-ar (English auto-translations
// of other tracks), pulled dozens of files per video and tripped HTTP 429. `skip=translated_subs`
// keeps YouTube from offering those translations at all on the auto-caption attempt.
// `--js-runtimes node`: yt-dlp only auto-detects deno; with no runtime at all it runs in a
// deprecated mode and warns on every call. Node is always present since the worker itself is Node.
function taoArgv(videoId: string, thuMucTam: string, cookiesPath: string | null, tuDong: boolean): string[] {
  return [
    '--skip-download',
    ...(tuDong
      ? ['--write-auto-subs', '--sub-lang', 'en-orig,en', '--extractor-args', 'youtube:skip=translated_subs']
      : ['--write-subs', '--sub-lang', 'en,en-US,en-GB']),
    '--sub-format', 'json3',
    '--js-runtimes', 'node',
    // `--print` would imply --simulate and skip the caption file; `--print-to-file` does not.
    '--print-to-file', 'title', join(thuMucTam, '%(id)s.title.txt'),
    '-o', join(thuMucTam, '%(id)s'),
    `https://www.youtube.com/watch?v=${videoId}`,
    ...(cookiesPath !== null ? ['--cookies', cookiesPath] : []),
  ]
}

// `en-orig` is the untranslated original track, `en` the plain one; anything else (en-US, en-GB,
// ...) is a regional variant we only fall back to. Explicit ranks, because `.sort()[0]` would
// pick `en-GB` over `en-orig`.
function hangUuTien(ten: string, videoId: string): number {
  if (ten === `${videoId}.en-orig.json3`) return 0
  if (ten === `${videoId}.en.json3`) return 1
  return 2
}

function chiTietLoi(stderr: string, exitCode: number): string {
  const dong = stderr.split(/\r?\n/).filter((d) => d.trim().length > 0)
  return dong.length > 0 ? (dong[dong.length - 1] as string).trim() : `yt-dlp exit ${exitCode}`
}

interface PhuDeDoc {
  doan: DoanTho[]
  tu: Tu[]
}

// Null means "treat as not found" — covers a missing file, one that decodes to zero usable
// segments (e.g. an empty auto-generated track) and one cut short (yt-dlp killed at the timeout
// mid-write), so callers don't need a separate check. A truncated file is logged, not thrown:
// the exit code / timeout is the real story and is reported by chayRoiTim.
async function docSuKien(d: LayPhuDeDeps, duong: string): Promise<PhuDeDoc | null> {
  const noiDung = await d.docTep(duong)
  if (noiDung === null) return null
  let json: { events?: Json3Event[] }
  try {
    json = JSON.parse(noiDung) as { events?: Json3Event[] }
  } catch {
    d.log?.(`yt-dlp: ${duong} không phải JSON hợp lệ (tệp bị cắt?) — bỏ qua`)
    return null
  }
  const doan = parseJson3(json.events ?? [])
  return doan.length > 0 ? { doan, tu: parseTuJson3(json.events ?? []) } : null
}

// First usable `<id>.en*.json3` in priority order — a file that decodes to zero segments is
// skipped rather than ending the search, since a regional variant may still be usable.
async function timDoan(videoId: string, d: LayPhuDeDeps): Promise<PhuDeDoc | null> {
  const re = new RegExp(`^${thoatRegex(videoId)}\\.en.*\\.json3$`)
  const tep = (await d.lietKe(d.thuMucTam))
    .filter((f) => re.test(f))
    .sort((a, b) => hangUuTien(a, videoId) - hangUuTien(b, videoId) || a.localeCompare(b))
  for (const f of tep) {
    const doan = await docSuKien(d, join(d.thuMucTam, f))
    if (doan !== null) return doan
  }
  return null
}

// yt-dlp treats a failed caption download as a WARNING and still exits 0 — a 429 or a dropped
// connection would otherwise reach the page as the final-sounding "video has no subtitles".
const RE_TAI_PHU_DE_LOI = /Unable to download (?:video )?subtitles|HTTP Error \d{3}/

function dongCanhBao(stderr: string): string[] {
  return stderr.split(/\r?\n/).map((dong) => dong.trim()).filter((dong) => /^(WARNING|ERROR):/.test(dong))
}

// yt-dlp can exit non-zero AFTER the caption file is on disk (seen with a read-only cookie jar:
// the json3 is written, then the jar re-save on close raises and the process exits 1). The file
// is the result that matters, so a usable one wins over the exit code; the stderr still goes to
// the log so the underlying problem stays visible.
async function chayRoiTim(videoId: string, d: LayPhuDeDeps, tuDong: boolean): Promise<PhuDeDoc | null | { loi: 'ytdlp'; chiTiet: string }> {
  const r = await d.chay('yt-dlp', taoArgv(videoId, d.thuMucTam, d.cookiesPath, tuDong))
  const doan = await timDoan(videoId, d)
  if (r.exitCode !== 0) {
    const chiTiet = chiTietLoi(r.stderr, r.exitCode)
    if (doan === null) return { loi: 'ytdlp', chiTiet }
    d.log?.(`yt-dlp exit ${r.exitCode} nhưng đã có phụ đề, tiếp tục — ${chiTiet}`)
    return doan
  }
  const canhBao = dongCanhBao(r.stderr)
  if (canhBao.length > 0) d.log?.(`yt-dlp: ${canhBao.join(' | ')}`)
  if (doan === null) {
    const loiTai = canhBao.find((dong) => RE_TAI_PHU_DE_LOI.test(dong))
    if (loiTai !== undefined) return { loi: 'ytdlp', chiTiet: loiTai }
  }
  return doan
}

// The title is translation context only: a missing, blank or unreadable file never fails the
// task, but it is logged — without it the translation quietly loses that context.
async function docTieuDe(videoId: string, d: LayPhuDeDeps): Promise<{ tieuDe?: string }> {
  let noiDung: string | null
  try {
    noiDung = await d.docTep(join(d.thuMucTam, `${videoId}.title.txt`))
  } catch (err) {
    d.log?.(`yt-dlp: không đọc được tiêu đề video — dịch không có tiêu đề (${err instanceof Error ? err.message : String(err)})`)
    return {}
  }
  const tieuDe = noiDung?.split(/\r?\n/).map((dong) => dong.trim()).find((dong) => dong.length > 0)
  if (tieuDe === undefined) {
    d.log?.('yt-dlp: không có tiêu đề video — dịch không có tiêu đề')
    return {}
  }
  return { tieuDe }
}

export async function layPhuDe(videoId: string, d: LayPhuDeDeps): Promise<KetQuaPhuDe> {
  const thuCong = await chayRoiTim(videoId, d, false)
  if (thuCong !== null && 'loi' in thuCong) return thuCong
  if (thuCong !== null) return { ...thuCong, nguon: 'thu_cong', ...(await docTieuDe(videoId, d)) }

  const tuDong = await chayRoiTim(videoId, d, true)
  if (tuDong !== null && 'loi' in tuDong) return tuDong
  if (tuDong === null) return { loi: 'khong_co_phu_de' }
  return { ...tuDong, nguon: 'tu_dong', ...(await docTieuDe(videoId, d)) }
}
