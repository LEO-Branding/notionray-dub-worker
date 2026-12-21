import type { Doan } from '../bang.js'

// A short first chunk lets the owner hear the opening line within ~30 s; later chunks are
// large to amortise per-chunk overhead (TTS batch, fit, manifest publish).
export const DOAN_DAU_MS = 30_000
export const DOAN_DAU_TOI_THIEU = 3
export const DOAN_SAU_MS = 180_000

export function chiaDoan(dong: readonly Doan[]): Doan[][] {
  const ketQua: Doan[][] = []
  let vt = 0
  while (vt < dong.length) {
    const dau = dong[vt] as Doan
    const dau1 = ketQua.length === 0
    const gioiHan = dau.batDauMs + (dau1 ? DOAN_DAU_MS : DOAN_SAU_MS)
    let het = vt + 1
    while (het < dong.length && (dong[het] as Doan).batDauMs < gioiHan) het++
    if (dau1) het = Math.min(dong.length, Math.max(het, vt + DOAN_DAU_TOI_THIEU))
    ketQua.push(dong.slice(vt, het))
    vt = het
  }
  return ketQua
}

// Same "has something to voice" rule as sinhTts (viet, else goc, after trim); that rule is
// interleaved with its logging there (tts.ts), so the rule lives in both places and a change to one
// must be mirrored in the other; no test compares them.
export function batDauMsSau(dong: readonly Doan[], tuViTri: number): number | undefined {
  for (let k = tuViTri; k < dong.length; k++) {
    const x = dong[k] as Doan
    if (x.viet.trim() !== '' || x.goc.trim() !== '') return x.batDauMs
  }
  return undefined
}
