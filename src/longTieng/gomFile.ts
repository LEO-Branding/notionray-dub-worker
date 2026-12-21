import { execa } from 'execa'
import { join } from 'node:path'
import type { ChayLenh } from './amThanh.js'

// `tep` is already speed-adjusted; playStart/playDur come from khopThoiLuong and are passed through.
// `batDauMs` is the source row's start: the app maps a segment back to the LIVE table by it, because `i`
// is frozen at dub time and goes stale as soon as a row is inserted or deleted .
// `heSo` is the khopThoiLuong speed factor actually applied to `tep` (1 = untouched); the review UI shows it to flag rushed lines.
// `tocDoVideo` is the YouTube rate the player sets while this clip plays; playStart/playDur are in that video's time.
export interface Clip { i: number; tep: string; durMs: number; playStart: number; playDur: number; batDauMs: number; heSo: number; tocDoVideo: number }

export interface GomFileDeps {
  thuMucTam: string
  chay?: ChayLenh
  kichThuocTep: (p: string) => Promise<number>
  tranBytes?: number
}

export interface FileRa { tep: string; ms: number }
export interface SegmentRa { i: number; file: number; offset: number; dur: number; playStart: number; playDur: number; batDauMs: number; heSo: number; tocDoVideo: number }

export class LoiGom extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LoiGom'
  }
}

// Same budget as amThanh.ts: a hung ffmpeg must not pin the single-task worker forever.
const TIMEOUT_MS = 600_000

async function chayMacDinh(file: string, args: readonly string[]): Promise<{ stdout: string }> {
  return execa(file, args, { timeout: TIMEOUT_MS })
}

const TRAN_BYTES_MAC_DINH = 9 * 1024 * 1024
// Every clip and sprite is encoded at this rate (amThanh.ts), so `durMs` maps to a whole sample count.
const TAN_SO = 24000

export async function gomFile(clips: readonly Clip[], d: GomFileDeps): Promise<{ files: FileRa[]; segments: SegmentRa[] }> {
  if (clips.length === 0) return { files: [], segments: [] }

  const chay = d.chay ?? chayMacDinh
  const tranBytes = d.tranBytes ?? TRAN_BYTES_MAC_DINH

  const files: FileRa[] = []
  const segments: SegmentRa[] = []
  // Shared across the whole recursion (not per-call) so a group that gets split never reuses
  // the <n> of a sibling — every ffmpeg attempt, kept or discarded, gets its own name.
  let dem = 0

  // Depth-first, first-half-before-second-half: this naturally visits clips in their original
  // input order, so `segments` comes out sorted without a separate sort pass.
  async function xuLyNhom(nhom: readonly Clip[]): Promise<void> {
    const n = dem++
    const outPath = join(d.thuMucTam, `sprite-${n}.m4a`)
    // Each clip is cut to exactly its `durMs` worth of samples before the join, so clip k starts at
    // the sum of the earlier `durMs`, the `offset` the manifest records. The concat demuxer cannot
    // do this: it keeps whole AAC frames (priming and end padding) of every input, and on ffmpeg 5.1
    // (the image's Debian ffmpeg) clip k landed ~20 ms × k late, 0.4–0.9 s by the end of a sprite.
    // The player then played the tail of the previous line and cut the end of this one.
    const loc = [
      ...nhom.map((c, k) => {
        const mau = Math.round((c.durMs * TAN_SO) / 1000)
        return `[${k}:a]aresample=${TAN_SO},apad=whole_len=${mau},atrim=end_sample=${mau}[a${k}]`
      }),
      `${nhom.map((_, k) => `[a${k}]`).join('')}concat=n=${nhom.length}:v=0:a=1[ra]`,
    ].join(';')
    // `-xerror`: by default ffmpeg logs a decode error on a damaged input and carries on, exiting
    // 0 with a SHORTER sprite — every `offset` after that clip would then point into the wrong
    // sentence while the task still reports success. Failing the run is the only honest option.
    // `-fflags +bitexact -map_metadata -1`: strip the encoder tag and timestamps the muxer would
    // otherwise write, so the same clips always produce a byte-identical sprite — NotionRay
    // dedupes uploads by sha256 (`POST /api/files` → `trung: true`), and a re-dub of an
    // unchanged video must hit that path instead of storing a second copy.
    await chay('ffmpeg', [
      '-y', '-xerror', ...nhom.flatMap((c) => ['-i', c.tep]),
      '-filter_complex', loc,
      '-map', '[ra]',
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', String(TAN_SO),
      '-fflags', '+bitexact', '-map_metadata', '-1',
      outPath,
    ])

    const size = await d.kichThuocTep(outPath)
    if (size === 0) throw new LoiGom('Gộp tệp âm ra tệp rỗng — xem log worker')
    if (size > tranBytes) {
      if (nhom.length === 1) {
        throw new LoiGom(`Một đoạn âm vượt trần ${tranBytes} byte — video quá dài để tách`)
      }
      const giua = Math.ceil(nhom.length / 2)
      await xuLyNhom(nhom.slice(0, giua))
      await xuLyNhom(nhom.slice(giua))
      return
    }

    const fileIdx = files.length
    let offset = 0
    for (const c of nhom) {
      segments.push({ i: c.i, file: fileIdx, offset, dur: c.durMs, playStart: c.playStart, playDur: c.playDur, batDauMs: c.batDauMs, heSo: c.heSo, tocDoVideo: c.tocDoVideo })
      offset += c.durMs
    }
    files.push({ tep: outPath, ms: offset })
  }

  await xuLyNhom(clips)

  return { files, segments }
}
