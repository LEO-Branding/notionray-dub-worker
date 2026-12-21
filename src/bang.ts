import { docKhoang, ghiThoiGian } from './thoiGian.js'

export interface Doan {
  i: number
  batDauMs: number
  ketThucMs: number
  goc: string
  viet: string
}

const TIEU_DE = ['Thời gian', 'Gốc', 'Tiếng Việt']

// `\|` is the pipe escape the app's importer honours (verified against NotionRay's server
// bundle: `| a\|b | v |` imports as cells `a|b` / `v`), and its exporter emits the same form back.
// Newlines become spaces because a hard break inside a cell splits the row across lines.
function thoatO(o: string): string {
  return o.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}

// The written cell must survive docKhoang (end > start AFTER rounding to 0.1 s), or the app and
// docBangCuoi both drop the row and every later `i` shifts by one. yt-dlp does emit 10–99 ms
// cues; those round to `00:04.3–00:04.3`, so the end is pushed to the next tenth instead.
function oThoiGian(batDauMs: number, ketThucMs: number): string {
  const batDau = ghiThoiGian(batDauMs)
  let ketThuc = ghiThoiGian(ketThucMs)
  if (ketThuc === batDau) ketThuc = ghiThoiGian(Math.round(batDauMs / 100) * 100 + 100)
  return `${batDau}–${ketThuc}`
}

export function sinhBang(doan: readonly Doan[]): string {
  const dong = doan.map((d) => `| ${oThoiGian(d.batDauMs, d.ketThucMs)} | ${thoatO(d.goc)} | ${thoatO(d.viet)} |`)
  return ['## Phụ đề', '', '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |', ...dong].join('\n') + '\n'
}

// Splits a `| a | b\|c | d |` row on pipes not preceded by `\`, trimming a leading/trailing
// bare pipe first so the split doesn't yield empty edge cells.
function tachO(dong: string): string[] {
  let s = dong.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  return s.split(/(?<!\\)\|/).map((c) => c.trim())
}

// The app exports its tables through remark, which may backslash-escape ANY ASCII punctuation
// (`~` for strikethrough, `<`, `!`, a leading `#`/`+`/`-`, ...), not just `|` — left in place the
// backslashes would be read aloud by TTS. CommonMark defines the escapable set as exactly this.
function boThoatO(o: string): string {
  return o.replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

// An odd run of trailing backslashes is a hard break; an even run is escaped literal `\`s.
function ketThucBangNgatCung(dong: string): boolean {
  const m = /\\+$/.exec(dong)
  return m !== null && m[0].length % 2 === 1
}

// The app exports a Shift+Enter inside a cell as `\` + newline INSIDE the row, so the rest of the
// row continues on the next line. Rejoined here (break → space) before any row splitting,
// otherwise the table would end at the first such line and every later row would be dropped.
function gopDongNgatCung(dongList: readonly string[]): string[] {
  const ketQua: string[] = []
  let i = 0
  while (i < dongList.length) {
    let dong = (dongList[i] as string).trimEnd()
    while (dong.trimStart().startsWith('|') && ketThucBangNgatCung(dong) && i + 1 < dongList.length) {
      dong = `${dong.slice(0, -1).trimEnd()} ${(dongList[i + 1] as string).trim()}`
      i++
    }
    ketQua.push(dong)
    i++
  }
  return ketQua
}

function laDongPhanCach(oList: string[]): boolean {
  return oList.length > 0 && oList.every((o) => /^:?-{3,}:?$/.test(o))
}

// Finds the closing ```` ``` ```` line index of the LAST ```youtube fence whose JSON body's
// videoId matches — scanning the whole document, not stopping at the first match (spec: LAST fence wins).
function timFenceCuoi(dongList: readonly string[], videoId: string): number | null {
  let ketQua: number | null = null
  let i = 0
  while (i < dongList.length) {
    if ((dongList[i] ?? '').trim() !== '```youtube') {
      i++
      continue
    }
    let j = i + 1
    while (j < dongList.length && (dongList[j] ?? '').trim() !== '```') j++
    if (j >= dongList.length) {
      i++
      continue
    }
    const than = dongList.slice(i + 1, j).join('\n')
    try {
      const duLieu = JSON.parse(than) as { videoId?: unknown }
      if (duLieu.videoId === videoId) ketQua = j
    } catch {
      // body isn't JSON — not a matching fence, keep scanning
    }
    i = j + 1
  }
  return ketQua
}

// Scans every pipe-table block from `tuIndex` to the end of the document and returns the data
// rows of the LAST one whose header matches TIEU_DE exactly; a different column count is ignored.
function timBangCuoi(dongList: readonly string[], tuIndex: number): string[] | null {
  let ketQua: string[] | null = null
  let i = tuIndex
  while (i < dongList.length) {
    const dongHienTai = dongList[i] ?? ''
    if (!dongHienTai.trim().startsWith('|')) {
      i++
      continue
    }
    const header = tachO(dongHienTai)
    const phanCach = tachO(dongList[i + 1] ?? '')
    if (phanCach.length !== header.length || !laDongPhanCach(phanCach)) {
      i++
      continue
    }
    let j = i + 2
    const dongDuLieu: string[] = []
    while (j < dongList.length && (dongList[j] ?? '').trim().startsWith('|')) {
      dongDuLieu.push(dongList[j] as string)
      j++
    }
    if (header.length === TIEU_DE.length && header.every((h, idx) => h === TIEU_DE[idx])) {
      ketQua = dongDuLieu
    }
    i = j
  }
  return ketQua
}

// `i` counts only VALID rows (time cell parses via docKhoang) — a broken row is skipped and
// does not consume an index, since the app's player highlights rows by this `i`.
function docDongDuLieu(dongDuLieu: readonly string[]): Doan[] {
  const ketQua: Doan[] = []
  let i = 0
  for (const dong of dongDuLieu) {
    const cells = tachO(dong).map(boThoatO)
    const khoang = docKhoang(cells[0] ?? '')
    if (khoang === null) continue
    ketQua.push({ i, batDauMs: khoang.batDauMs, ketThucMs: khoang.ketThucMs, goc: cells[1] ?? '', viet: cells[2] ?? '' })
    i++
  }
  return ketQua
}

export function docBangCuoi(markdown: string, videoId: string): Doan[] | null {
  const dongList = gopDongNgatCung(markdown.split('\n'))
  const ketThucFence = timFenceCuoi(dongList, videoId)
  if (ketThucFence === null) return null
  const dongDuLieu = timBangCuoi(dongList, ketThucFence + 1)
  if (dongDuLieu === null) return null
  return docDongDuLieu(dongDuLieu)
}
