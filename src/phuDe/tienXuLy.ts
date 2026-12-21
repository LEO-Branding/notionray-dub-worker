import type { DoanTho } from './ytdlp.js'

const THE_NHIEU = /\[.*?\]/g
const NGUOI_NOI = /^>>\s*/

export function locNhieu(d: DoanTho[]): DoanTho[] {
  const ketQua: DoanTho[] = []
  for (const doan of d) {
    const text = doan.text.replace(THE_NHIEU, '').replace(NGUOI_NOI, '').trim()
    if (text.length === 0) continue
    ketQua.push({ ...doan, text })
  }
  return ketQua
}

// A sentence boundary INSIDE a cue: closing punctuation, whitespace, then something that starts
// a sentence. The lookahead keeps "e.g. this" / "3.5 mm" whole; "Mr. Smith" still splits, which
// costs one tiny row, not a wrong translation.
const RANH_GIOI_CAU = /(?<=[.?!…]["')\]]?)\s+(?=["'([]?[A-Z0-9])/

// The table's time resolution: a piece shorter than this rounds to the same `mm:ss.d` as the
// piece after it, so two rows would show the same start (seen once on u1dW4z5Ye90).
const MANH_TOI_THIEU_MS = 100

// Auto-captions carry punctuation MID-cue ("…the join button. Also, give…"), where gopCau only
// looks at cue ends: the result was blocks of 2–4 sentences that gpt-4.1-mini split back apart,
// breaking the one-line-in/one-line-out contract. Each cue is split at its internal boundaries
// first, with durMs shared out by character count so gopCau still sees a continuous timeline.
// Pieces may overrun a very short cue by MANH_TOI_THIEU_MS each; kepChong trims the overlap.
export function tachCau(d: DoanTho[]): DoanTho[] {
  const ketQua: DoanTho[] = []
  for (const doan of d) {
    const phan = doan.text.split(RANH_GIOI_CAU).filter((p) => p.length > 0)
    if (phan.length <= 1) {
      ketQua.push(doan)
      continue
    }
    const tongKyTu = phan.reduce((s, p) => s + p.length, 0)
    let startMs = doan.startMs
    let conLai = doan.durMs
    phan.forEach((text, k) => {
      const laCuoi = k === phan.length - 1
      const durMs = Math.max(MANH_TOI_THIEU_MS, laCuoi ? conLai : Math.round((doan.durMs * text.length) / tongKyTu))
      ketQua.push({ text, startMs, durMs })
      startMs += durMs
      conLai -= durMs
    })
  }
  return ketQua
}

const KET_THUC_CAU = /[.?!…]$/
// Brief's boundary (merge only when gap < 500 ms) — deliberately stricter than the ported
// VietDub sentenceMerger, which allows a gap of exactly 500 ms to still merge.
const KHOANG_TRONG_TOI_DA_MS = 500
const THOI_LUONG_TOI_DA_MS = 10_000

export function gopCau(d: DoanTho[]): DoanTho[] {
  if (d.length === 0) return []

  const ketQua: DoanTho[] = []
  let con: DoanTho[] = [d[0] as DoanTho]

  for (let i = 1; i < d.length; i++) {
    const truoc = d[i - 1] as DoanTho
    const hienTai = d[i] as DoanTho
    const khoangTrong = hienTai.startMs - (truoc.startMs + truoc.durMs)

    const dauCau = con[0] as DoanTho
    const seThoiLuong = hienTai.startMs + hienTai.durMs - dauCau.startMs

    const ketThucBangDauCau = KET_THUC_CAU.test(truoc.text.trim())
    const khoangTrongQuaLon = khoangTrong >= KHOANG_TRONG_TOI_DA_MS
    const seQuaDai = seThoiLuong > THOI_LUONG_TOI_DA_MS

    if (ketThucBangDauCau || khoangTrongQuaLon || seQuaDai) {
      ketQua.push(gopDoan(con))
      con = [hienTai]
    } else {
      con.push(hienTai)
    }
  }
  ketQua.push(gopDoan(con))

  return ketQua
}

// End = the latest end among the pieces, not the last piece's: overlapping cues (auto-captions)
// can put a later piece earlier on the timeline, and "last end − first start" went negative.
function gopDoan(con: DoanTho[]): DoanTho {
  const dau = con[0] as DoanTho
  const ketThuc = Math.max(...con.map((c) => c.startMs + c.durMs))
  return {
    text: con.map((c) => c.text).join(' '),
    startMs: dau.startMs,
    durMs: Math.max(1, ketThuc - dau.startMs),
  }
}

// YouTube auto-caption cues overlap on the wire — 194/197 on one video started before the
// previous cue ended, because each cue carries ~2 rolling lines. Left alone, tachCau's
// proportional split puts a piece that comes LATER in the text EARLIER on the timeline, and
// gopCau then merges a sentence with a negative duration. Applied to the RAW cues first (before
// tachCau) it makes the timeline monotonic at the source; applied again after gopCau it is only a
// safety net for the table. A cue that starts no later than its predecessor keeps its end
// untouched (pulling it back would make it zero-length).
export function kepChong(d: DoanTho[]): DoanTho[] {
  return d.map((doan, k) => {
    const sau = d[k + 1]
    if (sau === undefined) return doan
    const ketThuc = doan.startMs + doan.durMs
    if (sau.startMs <= doan.startMs || ketThuc <= sau.startMs) return doan
    return { ...doan, durMs: sau.startMs - doan.startMs }
  })
}

// Vietnamese words are one syllable each; the extension's Vietnamese voice tables say 274–284
// words/min (≈ 4.6–4.7/s), and 4.5 leaves a little headroom.
const AM_TIET_MOI_GIAY = 4.5
const AM_TIET_TOI_THIEU = 4

// A row's frame runs to the next row's start, so the pause after a line is usable speech time;
// the last row only has its own duration.
export function toiDaAmTiet(dong: readonly DoanTho[]): number[] {
  return dong.map((d, k) => {
    const sau = dong[k + 1]
    const khungMs = sau !== undefined ? sau.startMs - d.startMs : d.durMs
    return Math.max(AM_TIET_TOI_THIEU, Math.floor((khungMs / 1000) * AM_TIET_MOI_GIAY))
  })
}
