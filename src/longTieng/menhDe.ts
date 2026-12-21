import type { Tu } from '../phuDe/ytdlp.js'

// A clause of one table row: its Vietnamese text and where it starts, in ms after the row start.
export interface MenhDe {
  text: string
  lechMs: number
}

const KHOANG_LANG_TOI_THIEU_MS = 700
const MENH_DE_TOI_THIEU_MS = 1000
const SO_TU_TOI_THIEU = 2
const SO_NEO_TOI_DA = 2
const LECH_CAT_TOI_DA = 0.25
// ≈ 15 chars/s, ordinary English speech. json3 gives word STARTS only: an auto-caption word
// "ends" where the next one starts, so its end alone never shows a pause. Capping it by its
// spoken length does; a long word with no pause after it still has no gap.
const MS_MOI_KY_TU = 65
const KHOANG_CACH_MENH_DE_MS = 50

// A cut sits right after punctuation that is followed by whitespace — "3,5" or "..." mid-run
// are not clause boundaries.
const LA_DAU_CAU = /[,.;:?!…]/
const LA_KHOANG_TRANG = /\s/

interface Neo {
  // Index of the first word of the clause this anchor starts.
  k: number
  ms: number
  lang: number
}

function soTu(tuNgu: readonly Tu[]): number {
  return tuNgu.reduce((s, t) => s + t.text.split(/\s+/).filter((x) => x.length > 0).length, 0)
}

function hopLe(neo: readonly Neo[], tuNgu: readonly Tu[], batDauMs: number, ketThucMs: number): boolean {
  const sapXep = [...neo].sort((a, b) => a.k - b.k)
  const moc = [{ k: 0, ms: batDauMs }, ...sapXep, { k: tuNgu.length, ms: ketThucMs }]
  for (let j = 0; j + 1 < moc.length; j++) {
    const dau = moc[j] as { k: number; ms: number }
    const cuoi = moc[j + 1] as { k: number; ms: number }
    if (cuoi.ms - dau.ms < MENH_DE_TOI_THIEU_MS) return false
    if (soTu(tuNgu.slice(dau.k, cuoi.k)) < SO_TU_TOI_THIEU) return false
  }
  return true
}

function chonNeo(tuNgu: readonly Tu[], batDauMs: number, ketThucMs: number): Neo[] {
  const ungVien: Neo[] = []
  for (let k = 1; k < tuNgu.length; k++) {
    const truoc = tuNgu[k - 1] as Tu
    const sau = tuNgu[k] as Tu
    const ketThuc = Math.min(truoc.endMs, truoc.startMs + MS_MOI_KY_TU * truoc.text.length)
    const lang = sau.startMs - ketThuc
    if (lang >= KHOANG_LANG_TOI_THIEU_MS) ungVien.push({ k, ms: sau.startMs, lang })
  }
  ungVien.sort((a, b) => b.lang - a.lang || a.k - b.k)
  const neo: Neo[] = []
  for (const n of ungVien) {
    if (neo.length === SO_NEO_TOI_DA) break
    if (hopLe([...neo, n], tuNgu, batDauMs, ketThucMs)) neo.push(n)
  }
  return neo.sort((a, b) => a.k - b.k)
}

function viTriCat(viet: string): number[] {
  const cat: number[] = []
  for (let p = 1; p < viet.length; p++) {
    if (LA_DAU_CAU.test(viet[p - 1] as string) && LA_KHOANG_TRANG.test(viet[p] as string)) cat.push(p)
  }
  return cat
}

// Splits a row at source pauses (anchors) that line up with punctuation in the translation, so
// each clause can be voiced at the moment the speaker says it. Always returns at least one item;
// a single item is the whole row, dubbed as one clip.
export function tachMenhDe(dong: { batDauMs: number; ketThucMs: number; viet: string }, tu: readonly Tu[]): MenhDe[] {
  const viet = dong.viet.trim()
  const caDong = [{ text: viet, lechMs: 0 }]
  const doDai = dong.ketThucMs - dong.batDauMs
  if (viet === '' || doDai <= 0) return caDong

  const tuNgu = tu.filter((t) => t.startMs >= dong.batDauMs && t.startMs < dong.ketThucMs)
  const neo = chonNeo(tuNgu, dong.batDauMs, dong.ketThucMs)
  const cat = viTriCat(viet)
  const chon: { cat: number; ms: number }[] = []
  for (const n of neo) {
    const dich = ((n.ms - dong.batDauMs) / doDai) * viet.length
    const sauCatTruoc = chon.length > 0 ? (chon[chon.length - 1] as { cat: number }).cat : 0
    let tot: number | null = null
    for (const c of cat) {
      if (c <= sauCatTruoc || Math.abs(c - dich) > LECH_CAT_TOI_DA * viet.length) continue
      if (tot === null || Math.abs(c - dich) < Math.abs(tot - dich)) tot = c
    }
    if (tot !== null) chon.push({ cat: tot, ms: n.ms })
  }
  if (chon.length === 0) return caDong

  const ketQua: MenhDe[] = []
  let tu0 = 0
  let lech = 0
  for (const c of [...chon, { cat: viet.length, ms: 0 }]) {
    const text = viet.slice(tu0, c.cat).trim()
    if (text === '') return caDong
    ketQua.push({ text, lechMs: lech })
    tu0 = c.cat
    lech = c.ms - dong.batDauMs
  }
  return ketQua
}

// Start of each clause inside the composed clip: at its anchor, or 50 ms after the previous
// clause when that one runs past the anchor — clauses never overlap.
export function datMenhDe(lechMs: readonly number[], durMs: readonly number[]): number[] {
  const batDau: number[] = []
  lechMs.forEach((lech, k) => {
    const truoc = k > 0 ? (batDau[k - 1] as number) + (durMs[k - 1] as number) + KHOANG_CACH_MENH_DE_MS : -Infinity
    batDau.push(Math.max(lech, truoc))
  })
  return batDau
}
