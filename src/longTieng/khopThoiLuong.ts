export interface DauVao {
  i: number
  batDauMs: number
  ketThucMs: number
  amMs: number
}

// heSo 0.9..1.5 audio speed factor (under 1 = slowed to fill a short line's slot); tocDoVideo 0.75..1 (0.05 steps) is the YouTube rate the player
// sets while the clip plays; playDur is VIDEO time: ceil(amMs / heSo × tocDoVideo).
export interface DauRa {
  i: number
  heSo: number
  tocDoVideo: number
  playStart: number
  playDur: number
}

const GAP = 50
const HE_SO_TOI_DA = 1.5
const VIDEO_TOI_THIEU = 0.75
// Under a 10% overflow the speed-up is not noticeable, so the video keeps its rate.
const R_VUNG_CHET = 1.1
// Past this even 0.75 video × 1.5 audio cannot fit; later rows get pushed.
const R_TOI_DA = 2
// The player keeps the original at the viewer's level (default 0) through gaps, so a line much
// shorter than its slot leaves audible silence (~2 s measured on IFNum8_oAD8). Such a line is
// slowed, never past 0.9x: slower drags the voice. A shortfall under 1 s is left alone.
const HE_SO_TOI_THIEU = 0.9
const HO_TOI_THIEU_MS = 1000
// Float slack for the rounding helpers: 1.1 × 1000 is 1100.0000000000002 in binary, and a raw
// ceil would turn that into a 1-ms overrun.
const EPS = 1e-6

// YouTube floors the playback rate to 0.05 steps (wave B probe on production: 0.88 plays as
// 0.85), so v must already sit on that grid or playDur would not match what actually plays.
function floor05(x: number): number {
  return Math.floor(x * 20 + EPS) / 20
}

function ceil3(x: number): number {
  return Math.ceil(x * 1000 - EPS) / 1000
}

// Rounding always goes the way that keeps the clip inside its budget: the video rate down, the
// audio speed-up up — so ceil(amMs / heSo × v) never exceeds budget for r ≤ 2.
function chon(amMs: number, budget: number): { heSo: number; tocDoVideo: number } {
  // No budget left (an earlier overflow pushed this segment past its own slot) → the maximum
  // catch-up regardless of this segment's own length, so the drift stops compounding.
  if (budget <= 0) return { heSo: HE_SO_TOI_DA, tocDoVideo: VIDEO_TOI_THIEU }
  const r = amMs / budget
  // ceil3 keeps amMs / heSo within the budget.
  if (r <= 1) return { heSo: amMs > 0 && budget - amMs >= HO_TOI_THIEU_MS ? Math.max(HE_SO_TOI_THIEU, ceil3(r)) : 1, tocDoVideo: 1 }
  if (r <= R_VUNG_CHET) return { heSo: ceil3(r), tocDoVideo: 1 }
  if (r > R_TOI_DA) return { heSo: HE_SO_TOI_DA, tocDoVideo: VIDEO_TOI_THIEU }
  // The extension's split: video and audio each give half the gap, v = 2 / (1 + r), so the clip
  // spans exactly `budget` of video time. Below 0.75 (r > 5/3) the audio takes the rest. Flooring
  // v can leave r·v under 1 (r just past 1.105 → v 0.90): the slower video alone then covers the
  // overflow, and heSo stays at 1 because the app drops values under 1.
  const v = Math.max(VIDEO_TOI_THIEU, floor05(2 / (1 + r)))
  return { heSo: Math.max(1, ceil3(r * v)), tocDoVideo: v }
}

// Fits dubbed audio into the caption timeline (spec §3.4, meet in the middle): each segment is
// sped up and/or played over a slowed video, and — when even that isn't enough — the overflow
// pushes later segments' playStart later rather than truncating audio. The player reads
// playStart per segment, so padding inside the sprite would only waste bytes.
// Input must be ascending by batDauMs (callers pass rows in table order).
// `tiep` resumes a fit that was cut into chunks, so per-chunk calls equal one call over all rows:
// `truoc` is the last row of the previous chunk (the first row then takes the k > 0 branch), and
// `batDauMsSau` is the next VOICED row's batDauMs (blank rows skipped), standing in for the last
// row's ketThucMs.
export function khopThoiLuong(
  v: readonly DauVao[],
  tiep?: { truoc?: { playStart: number; playDur: number }; batDauMsSau?: number },
): DauRa[] {
  const ketQua: DauRa[] = []
  let prevPlayStart = tiep?.truoc?.playStart ?? 0
  let prevPlayDur = tiep?.truoc?.playDur ?? 0
  const coTruoc = tiep?.truoc !== undefined
  for (let k = 0; k < v.length; k++) {
    const item = v[k] as DauVao
    const sau = v[k + 1]
    const playStart = k === 0 && !coTruoc ? item.batDauMs : Math.max(item.batDauMs, prevPlayStart + prevPlayDur + GAP)
    // Budget is measured from the actual (possibly pushed) playStart, not batDauMs — an
    // earlier overflow that pushes this segment also eats into its own budget. The last
    // segment mirrors this against ketThucMs so a push shrinks its tail budget too.
    const moc = sau !== undefined ? sau.batDauMs : (tiep?.batDauMsSau ?? item.ketThucMs)
    const budget = moc - playStart - GAP
    const { heSo, tocDoVideo } = chon(item.amMs, budget)
    // playDur uses the ROUNDED heSo and v, the values actually applied downstream.
    // The 0 floor keeps an empty clip at 0 instead of the -0 that ceil(-EPS) gives.
    const playDur = Math.max(0, Math.ceil((item.amMs * tocDoVideo) / heSo - EPS))
    ketQua.push({ i: item.i, heSo, tocDoVideo, playStart, playDur })
    prevPlayStart = playStart
    prevPlayDur = playDur
  }
  return ketQua
}
