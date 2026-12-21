import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { layPhuDe, parseJson3, parseTuJson3, type Json3Event } from './ytdlp.js'

describe('parseJson3', () => {
  // Ported from VietDub json3Parser.test.ts, converted seconds → ms integers.
  it('joins segs, keeps ms ints', () => {
    const events: Json3Event[] = [
      { tStartMs: 18500, dDurationMs: 2300, segs: [{ utf8: 'Never gonna ' }, { utf8: 'give you up' }] },
      { tStartMs: 20800, dDurationMs: 2100, segs: [{ utf8: 'Never gonna let you down' }] },
    ]
    expect(parseJson3(events)).toEqual([
      { text: 'Never gonna give you up', startMs: 18500, durMs: 2300 },
      { text: 'Never gonna let you down', startMs: 20800, durMs: 2100 },
    ])
  })

  it('skips events without segs', () => {
    const events = [
      { tStartMs: 0, dDurationMs: 1000 },
      { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: 'Hello' }] },
    ] as Json3Event[]
    expect(parseJson3(events)).toEqual([{ text: 'Hello', startMs: 1000, durMs: 2000 }])
  })

  it('drops events with empty text after trim', () => {
    const events: Json3Event[] = [
      { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: ' ' }] },
      { tStartMs: 1000, dDurationMs: 2000, segs: [{ utf8: '\n' }] },
    ]
    expect(parseJson3(events)).toEqual([])
  })

  it('collapses internal whitespace across joined segs', () => {
    const events: Json3Event[] = [
      { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hello\n' }, { utf8: '  world' }] },
    ]
    expect(parseJson3(events)).toEqual([{ text: 'Hello world', startMs: 0, durMs: 1000 }])
  })

  it('rounds fractional ms to integers', () => {
    const events: Json3Event[] = [{ tStartMs: 1000.4, dDurationMs: 2000.6, segs: [{ utf8: 'x' }] }]
    expect(parseJson3(events)).toEqual([{ text: 'x', startMs: 1000, durMs: 2001 }])
  })

  it('drops events without dDurationMs (would be NaN) or with a non-positive duration; missing tStartMs → 0', () => {
    const events: Json3Event[] = [
      { tStartMs: 0, segs: [{ utf8: 'no duration' }] },
      { tStartMs: 500, dDurationMs: 0, segs: [{ utf8: 'zero' }] },
      { dDurationMs: 800, segs: [{ utf8: 'no start' }] },
    ]
    expect(parseJson3(events)).toEqual([{ text: 'no start', startMs: 0, durMs: 800 }])
  })
})

describe('parseTuJson3', () => {
  it('word start = tStartMs + tOffsetMs; end = next word start, the last one the event end', () => {
    const events: Json3Event[] = [
      { tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: 'hey' }, { utf8: ' guys', tOffsetMs: 240 }, { utf8: ' welcome', tOffsetMs: 900 }] },
    ]
    expect(parseTuJson3(events)).toEqual([
      { text: 'hey', startMs: 1000, endMs: 1240 },
      { text: 'guys', startMs: 1240, endMs: 1900 },
      { text: 'welcome', startMs: 1900, endMs: 4000 },
    ])
  })

  it('a manual cue (one seg, no tOffsetMs) is one entry spanning the event', () => {
    const events: Json3Event[] = [{ tStartMs: 500, dDurationMs: 2000, segs: [{ utf8: 'Never gonna give you up' }] }]
    expect(parseTuJson3(events)).toEqual([{ text: 'Never gonna give you up', startMs: 500, endMs: 2500 }])
  })

  it('missing dDurationMs → the last word ends at its own start, never NaN', () => {
    const events: Json3Event[] = [{ tStartMs: 100, segs: [{ utf8: 'a' }, { utf8: ' b', tOffsetMs: 300 }] }]
    expect(parseTuJson3(events)).toEqual([
      { text: 'a', startMs: 100, endMs: 400 },
      { text: 'b', startMs: 400, endMs: 400 },
    ])
  })

  it('drops newline/blank segs and whole [Music]-style tags; skips events without segs', () => {
    const events = [
      { tStartMs: 0, dDurationMs: 1000 },
      { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: '[Music]' }] },
      { tStartMs: 2000, dDurationMs: 10, segs: [{ utf8: '\n' }] },
      { tStartMs: 3000, dDurationMs: 1000, segs: [{ utf8: 'ok' }, { utf8: ' ', tOffsetMs: 200 }] },
    ] as Json3Event[]
    expect(parseTuJson3(events)).toEqual([{ text: 'ok', startMs: 3000, endMs: 4000 }])
  })

  it('sorts by start across overlapping auto-caption events', () => {
    const events: Json3Event[] = [
      { tStartMs: 2000, dDurationMs: 500, segs: [{ utf8: 'later' }] },
      { tStartMs: 1000, dDurationMs: 4000, segs: [{ utf8: 'earlier' }] },
    ]
    expect(parseTuJson3(events).map((t) => t.text)).toEqual(['earlier', 'later'])
  })
})

const THU_MUC = '/tmp'

function chayOk(): { stdout: string; stderr: string; exitCode: number } {
  return { stdout: '', stderr: '', exitCode: 0 }
}

function json3(events: Json3Event[]): string {
  return JSON.stringify({ events })
}

// Attempt 1 (manual) and attempt 2 (auto) each carry a FIXED --sub-lang list: a regex like
// `en.*` also matched en-de/en-ar (English auto-translations of other tracks) and tripped 429.
// `--js-runtimes node` on both attempts: yt-dlp only auto-detects deno, and without any runtime
// it warns "extraction without a JS runtime has been deprecated" on every run.
// `--print-to-file` (unlike `--print`) does not imply --simulate, so the caption file is still written.
const ARGV_TIEU_DE = ['--print-to-file', 'title', join(THU_MUC, '%(id)s.title.txt')]
const ARGV_THU_CONG = ['--skip-download', '--write-subs', '--sub-lang', 'en,en-US,en-GB', '--sub-format', 'json3', '--js-runtimes', 'node', ...ARGV_TIEU_DE]
const ARGV_TU_DONG = [
  '--skip-download', '--write-auto-subs', '--sub-lang', 'en-orig,en',
  '--extractor-args', 'youtube:skip=translated_subs', '--sub-format', 'json3', '--js-runtimes', 'node', ...ARGV_TIEU_DE,
]

function docTepTheoTen(tep: Record<string, string>): (p: string) => Promise<string | null> {
  return async (p: string) => tep[p] ?? null
}

describe('layPhuDe', () => {
  it('finds manual subs after attempt 1 → nguon thu_cong, does not run attempt 2', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid1.en.json3')]: json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }]) }))
    const lietKe = vi.fn().mockResolvedValue(['vid1.en.json3'])
    const r = await layPhuDe('vid1', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toEqual({ doan: [{ text: 'Hi', startMs: 0, durMs: 1000 }], nguon: 'thu_cong', tu: [{ text: 'Hi', startMs: 0, endMs: 1000 }] })
    expect(chay).toHaveBeenCalledTimes(1)
    expect(lietKe).toHaveBeenCalledTimes(1)
  })

  it('attempt 1 also accepts a regional manual track (en-US) when plain en is absent', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid1.en-US.json3')]: json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }]) }))
    const lietKe = vi.fn().mockResolvedValue(['vid1.en-US.json3'])
    const r = await layPhuDe('vid1', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toEqual({ doan: [{ text: 'Hi', startMs: 0, durMs: 1000 }], nguon: 'thu_cong', tu: [{ text: 'Hi', startMs: 0, endMs: 1000 }] })
    expect(chay).toHaveBeenCalledTimes(1)
  })

  it('falls back to auto subs when no manual file exists, globs <id>.en*.json3', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid2.en-orig.json3')]: json3([{ tStartMs: 0, dDurationMs: 500, segs: [{ utf8: 'Yo' }] }]) }))
    const lietKe = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(['vid2.en-orig.json3', 'other.file'])
    const r = await layPhuDe('vid2', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toEqual({ doan: [{ text: 'Yo', startMs: 0, durMs: 500 }], nguon: 'tu_dong', tu: [{ text: 'Yo', startMs: 0, endMs: 500 }] })
    expect(chay).toHaveBeenCalledTimes(2)
    const args2 = chay.mock.calls[1]?.[1] as string[]
    expect(args2).toContain('--write-auto-subs')
    expect(args2).not.toContain('--write-subs')
    expect(args2[args2.indexOf('--sub-lang') + 1]).toBe('en-orig,en')
  })

  it('several en* files → prefers en-orig over en over the rest, regardless of listing order', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const noiDung = (t: string): string => json3([{ tStartMs: 0, dDurationMs: 500, segs: [{ utf8: t }] }])
    const docTep = vi.fn(docTepTheoTen({
      [join(THU_MUC, 'vid11.en-GB.json3')]: noiDung('gb'),
      [join(THU_MUC, 'vid11.en.json3')]: noiDung('en'),
      [join(THU_MUC, 'vid11.en-orig.json3')]: noiDung('orig'),
    }))
    const lietKe = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(['vid11.en-GB.json3', 'vid11.en.json3', 'vid11.en-orig.json3'])
    const r = await layPhuDe('vid11', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toMatchObject({ doan: [{ text: 'orig' }], nguon: 'tu_dong' })
    // One caption file read; the other call is the title file.
    expect(docTep.mock.calls.filter(([p]) => p.endsWith('.json3'))).toHaveLength(1)

    docTep.mockClear()
    lietKe.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce(['vid11.en-GB.json3', 'vid11.en.json3'])
    const r2 = await layPhuDe('vid11', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r2).toMatchObject({ doan: [{ text: 'en' }] })
  })

  it('both attempts exit 0 but no file found → khong_co_phu_de', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn().mockResolvedValue(null)
    const lietKe = vi.fn().mockResolvedValue([])
    const r = await layPhuDe('vid3', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toEqual({ loi: 'khong_co_phu_de' })
  })

  // yt-dlp downgrades a failed caption download to a WARNING and exits 0 — without this, a
  // rate-limited run reads as the final-sounding "video has no subtitles" with an empty log.
  it('exit 0 + no file + stderr "Unable to download video subtitles … HTTP Error 429" → ytdlp error (retryable), warning logged', async () => {
    const stderr = '[youtube] vidA: Downloading webpage\nWARNING: [youtube] vidA: Unable to download video subtitles for \'en\': HTTP Error 429: Too Many Requests\n'
    const chay = vi.fn().mockResolvedValueOnce(chayOk()).mockResolvedValueOnce({ stdout: '', stderr, exitCode: 0 })
    const docTep = vi.fn().mockResolvedValue(null)
    const lietKe = vi.fn().mockResolvedValue([])
    const log = vi.fn()
    const r = await layPhuDe('vidA', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe, log })
    expect(r).toEqual({ loi: 'ytdlp', chiTiet: "WARNING: [youtube] vidA: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests" })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('HTTP Error 429'))
  })

  it('exit 0 + no file + only the "no subtitles for the requested languages" warning → khong_co_phu_de, warning still logged', async () => {
    const stderr = 'WARNING: [youtube] vidB: There are no subtitles for the requested languages\n'
    const chay = vi.fn().mockResolvedValue({ stdout: '', stderr, exitCode: 0 })
    const log = vi.fn()
    const r = await layPhuDe('vidB', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep: vi.fn().mockResolvedValue(null), lietKe: vi.fn().mockResolvedValue([]), log })
    expect(r).toEqual({ loi: 'khong_co_phu_de' })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('no subtitles for the requested languages'))
  })

  it('truncated json3 (not valid JSON) is skipped with a log line, the next en* file is still tried', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({
      [join(THU_MUC, 'vidC.en-orig.json3')]: '{"events": [{"tStartMs": 0, "dDu',
      [join(THU_MUC, 'vidC.en.json3')]: json3([{ tStartMs: 0, dDurationMs: 500, segs: [{ utf8: 'Ok' }] }]),
    }))
    const lietKe = vi.fn().mockResolvedValue(['vidC.en-orig.json3', 'vidC.en.json3'])
    const log = vi.fn()
    const r = await layPhuDe('vidC', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe, log })
    expect(r).toEqual({ doan: [{ text: 'Ok', startMs: 0, durMs: 500 }], nguon: 'thu_cong', tu: [{ text: 'Ok', startMs: 0, endMs: 500 }] })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('không phải JSON hợp lệ'))
  })

  it('truncated json3 after a timeout exit (124) → ytdlp error naming the timeout, not a SyntaxError', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '', stderr: 'yt-dlp quá 180 s', exitCode: 124 })
    const docTep = vi.fn().mockResolvedValue('{"events": [tru')
    const lietKe = vi.fn().mockResolvedValue(['vidD.en.json3'])
    const r = await layPhuDe('vidD', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe, log: vi.fn() })
    expect(r).toEqual({ loi: 'ytdlp', chiTiet: 'yt-dlp quá 180 s' })
  })

  it('manual file present but decodes to zero segments → falls through to attempt 2', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({
      [join(THU_MUC, 'vid8.en.json3')]: json3([]), // present, but no usable segments
      [join(THU_MUC, 'vid8.en-orig.json3')]: json3([{ tStartMs: 0, dDurationMs: 500, segs: [{ utf8: 'Yo' }] }]),
    }))
    const lietKe = vi.fn().mockResolvedValueOnce(['vid8.en.json3']).mockResolvedValueOnce(['vid8.en.json3', 'vid8.en-orig.json3'])
    const r = await layPhuDe('vid8', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toEqual({ doan: [{ text: 'Yo', startMs: 0, durMs: 500 }], nguon: 'tu_dong', tu: [{ text: 'Yo', startMs: 0, endMs: 500 }] })
    expect(chay).toHaveBeenCalledTimes(2)
  })

  it('both attempts present but decode to zero segments → khong_co_phu_de', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn().mockResolvedValue(json3([]))
    const lietKe = vi.fn().mockResolvedValue(['vid9.en.json3'])
    const r = await layPhuDe('vid9', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(r).toEqual({ loi: 'khong_co_phu_de' })
  })

  it('non-zero exit on attempt 1 and no file → ytdlp error with last non-empty stderr line, no attempt 2', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '', stderr: 'warn: x\nERROR: video unavailable\n\n', exitCode: 1 })
    const r = await layPhuDe('vid4', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep: vi.fn(), lietKe: vi.fn().mockResolvedValue([]) })
    expect(r).toEqual({ loi: 'ytdlp', chiTiet: 'ERROR: video unavailable' })
    expect(chay).toHaveBeenCalledTimes(1)
  })

  // Observed with yt-dlp 2026.08.19 and a read-only cookie jar: the json3 is written, then the
  // jar re-save on close raises PermissionError → exit 1. The file is the result that matters.
  it('non-zero exit on attempt 1 but a usable json3 exists → thu_cong success, stderr goes to log, no attempt 2', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '', stderr: "Traceback...\nPermissionError: [Errno 13] Permission denied: 'cookies.txt'\n", exitCode: 1 })
    // The title file is present so the only log line is the exit-code one.
    const docTep = vi.fn(docTepTheoTen({
      [join(THU_MUC, 'vid12.en.json3')]: json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }]),
      [join(THU_MUC, 'vid12.title.txt')]: 'T',
    }))
    const lietKe = vi.fn().mockResolvedValue(['vid12.en.json3'])
    const log = vi.fn()
    const r = await layPhuDe('vid12', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe, log })
    expect(r).toEqual({ doan: [{ text: 'Hi', startMs: 0, durMs: 1000 }], nguon: 'thu_cong', tu: [{ text: 'Hi', startMs: 0, endMs: 1000 }], tieuDe: 'T' })
    expect(chay).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toMatch(/exit 1.*PermissionError/)
  })

  it('non-zero exit on attempt 2 but a usable json3 exists → tu_dong success', async () => {
    const chay = vi
      .fn()
      .mockResolvedValueOnce(chayOk())
      .mockResolvedValueOnce({ stdout: '', stderr: 'PermissionError: cookies.txt', exitCode: 1 })
    const docTep = vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid13.en-orig.json3')]: json3([{ tStartMs: 0, dDurationMs: 500, segs: [{ utf8: 'Yo' }] }]) }))
    const lietKe = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(['vid13.en-orig.json3'])
    const r = await layPhuDe('vid13', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe, log: vi.fn() })
    expect(r).toEqual({ doan: [{ text: 'Yo', startMs: 0, durMs: 500 }], nguon: 'tu_dong', tu: [{ text: 'Yo', startMs: 0, endMs: 500 }] })
    expect(chay).toHaveBeenCalledTimes(2)
  })

  it('non-zero exit on attempt 2 with empty stderr → chiTiet is "yt-dlp exit <code>"', async () => {
    const chay = vi
      .fn()
      .mockResolvedValueOnce(chayOk())
      .mockResolvedValueOnce({ stdout: '', stderr: '', exitCode: 2 })
    const docTep = vi.fn().mockResolvedValue(null)
    const r = await layPhuDe('vid5', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe: vi.fn().mockResolvedValue([]) })
    expect(r).toEqual({ loi: 'ytdlp', chiTiet: 'yt-dlp exit 2' })
  })

  it('includes --cookies only when cookiesPath is set', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn().mockResolvedValue(json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'x' }] }]))
    const lietKe = vi.fn().mockResolvedValue(['vid6.en.json3'])
    await layPhuDe('vid6', { cookiesPath: '/c.txt', chay, thuMucTam: THU_MUC, docTep, lietKe })
    const argsCom = chay.mock.calls[0]?.[1] as string[]
    expect(argsCom).toContain('--cookies')
    expect(argsCom[argsCom.indexOf('--cookies') + 1]).toBe('/c.txt')

    chay.mockClear()
    await layPhuDe('vid6', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    const argsKhongCookie = chay.mock.calls[0]?.[1] as string[]
    expect(argsKhongCookie).not.toContain('--cookies')
  })

  it('attempt 1 argv matches the exact contract', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn().mockResolvedValue(json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'x' }] }]))
    const lietKe = vi.fn().mockResolvedValue(['vid7.en.json3'])
    await layPhuDe('vid7', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(chay).toHaveBeenCalledWith('yt-dlp', [...ARGV_THU_CONG, '-o', join(THU_MUC, '%(id)s'), 'https://www.youtube.com/watch?v=vid7'])
  })

  it('attempt 2 argv matches the exact contract (auto-subs, fixed en-orig,en, skip translated)', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid10.en.json3')]: json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'x' }] }]) }))
    const lietKe = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(['vid10.en.json3'])
    await layPhuDe('vid10', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe })
    expect(chay).toHaveBeenNthCalledWith(2, 'yt-dlp', [...ARGV_TU_DONG, '-o', join(THU_MUC, '%(id)s'), 'https://www.youtube.com/watch?v=vid10'])
  })

  it('title file from --print-to-file → tieuDe (first non-empty line)', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const docTep = vi.fn(docTepTheoTen({
      [join(THU_MUC, 'vid1.en.json3')]: json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }]),
      [join(THU_MUC, 'vid1.title.txt')]: '\nHow to Cook Rice\nHow to Cook Rice\n',
    }))
    const r = await layPhuDe('vid1', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep, lietKe: vi.fn().mockResolvedValue(['vid1.en.json3', 'vid1.title.txt']) })
    expect(r).toMatchObject({ nguon: 'thu_cong', tieuDe: 'How to Cook Rice' })
  })

  it('missing or blank title file → no tieuDe key, captions still returned', async () => {
    const chay = vi.fn().mockResolvedValue(chayOk())
    const cap = json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }])
    const thieu = await layPhuDe('vid1', { cookiesPath: null, chay, thuMucTam: THU_MUC, docTep: vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid1.en.json3')]: cap })), lietKe: vi.fn().mockResolvedValue(['vid1.en.json3']) })
    expect(thieu).not.toHaveProperty('tieuDe')
    expect(thieu).toHaveProperty('doan')
    const trong = await layPhuDe('vid1', {
      cookiesPath: null, chay, thuMucTam: THU_MUC,
      docTep: vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid1.en.json3')]: cap, [join(THU_MUC, 'vid1.title.txt')]: '  \n' })),
      lietKe: vi.fn().mockResolvedValue(['vid1.en.json3']),
    })
    expect(trong).not.toHaveProperty('tieuDe')
  })

  it('tệp tiêu đề thiếu → ghi log; đọc tiêu đề lỗi (EACCES) → ghi log, vẫn trả phụ đề, không ném', async () => {
    const cap = json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi' }] }])
    const logThieu = vi.fn()
    await layPhuDe('vid1', {
      cookiesPath: null, chay: vi.fn().mockResolvedValue(chayOk()), thuMucTam: THU_MUC,
      docTep: vi.fn(docTepTheoTen({ [join(THU_MUC, 'vid1.en.json3')]: cap })), lietKe: vi.fn().mockResolvedValue(['vid1.en.json3']), log: logThieu,
    })
    expect(logThieu).toHaveBeenCalledWith(expect.stringContaining('không có tiêu đề video'))

    const logLoi = vi.fn()
    const docTep = vi.fn(async (p: string) => {
      if (p.endsWith('.title.txt')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      return cap
    })
    const r = await layPhuDe('vid1', { cookiesPath: null, chay: vi.fn().mockResolvedValue(chayOk()), thuMucTam: THU_MUC, docTep, lietKe: vi.fn().mockResolvedValue(['vid1.en.json3']), log: logLoi })
    expect(r).toMatchObject({ nguon: 'thu_cong' })
    expect(r).not.toHaveProperty('tieuDe')
    expect(logLoi).toHaveBeenCalledWith(expect.stringContaining('không đọc được tiêu đề video'))
  })
})
