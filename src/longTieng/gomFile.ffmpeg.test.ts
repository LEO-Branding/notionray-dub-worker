import { execa } from 'execa'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { doThoiLuongMs } from './amThanh.js'
import { gomFile, type Clip } from './gomFile.js'

// Real ffmpeg, no fakes: the bug this guards lives in how ffmpeg joins AAC clips, which a mocked
// `chay` cannot show. Each clip is a 50 ms tone followed by silence, so the tone onset in the
// decoded sprite marks where the clip really starts.
const SR = 24000
// Not multiples of an AAC frame (1024 samples ≈ 42.7 ms), so every clip carries end padding.
const DUR_MS = [1013, 777, 1531, 1250, 913, 1087, 655, 1999, 1121, 845]
const NGUONG = 0.03
const SAI_SO_MS = 8

let thuMuc: string

async function taoClip(tep: string, durMs: number): Promise<void> {
  await execa('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=1000:sample_rate=${SR}:duration=0.05`,
    '-af', `apad=whole_len=${Math.round((durMs * SR) / 1000)}`,
    // Same encoding as amThanh.ts writes every clip with.
    '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', String(SR),
    tep,
  ])
}

async function giaiMa(tep: string): Promise<Float32Array> {
  const { stdout } = await execa('ffmpeg', ['-v', 'error', '-i', tep, '-f', 'f32le', '-ac', '1', '-ar', String(SR), '-'], { encoding: 'buffer' })
  const bytes = new Uint8Array(stdout)
  return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
}

function diemBatDauMs(mau: Float32Array, tuMs: number): number {
  for (let k = Math.max(0, Math.round((tuMs * SR) / 1000)); k < mau.length; k++) {
    if (Math.abs(mau[k] as number) > NGUONG) return (k * 1000) / SR
  }
  return Number.NaN
}

beforeAll(async () => {
  thuMuc = await mkdtemp(join(tmpdir(), 'gom-ffmpeg-'))
})

afterAll(async () => {
  await rm(thuMuc, { recursive: true, force: true })
})

describe('gomFile — ffmpeg thật', () => {
  it('mỗi clip bắt đầu đúng offset trong sprite, không lệch dần theo số clip', async () => {
    const clips: Clip[] = []
    for (const [i, ms] of DUR_MS.entries()) {
      const tep = join(thuMuc, `clip-${i}.m4a`)
      await taoClip(tep, ms)
      // durMs is measured the way the pipeline measures it.
      const durMs = await doThoiLuongMs(tep)
      clips.push({ i, tep, durMs, playStart: i * 3000, playDur: durMs, batDauMs: i * 3000, heSo: 1, tocDoVideo: 1 })
    }

    const ra = await gomFile(clips, { thuMucTam: thuMuc, kichThuocTep: async (p) => (await stat(p)).size })

    expect(ra.files).toHaveLength(1)
    const mau = await giaiMa((ra.files[0] as { tep: string }).tep)
    const lech = ra.segments.map((s) => Math.round(diemBatDauMs(mau, s.offset - 100) - s.offset))
    expect(lech.every((x) => Math.abs(x) <= SAI_SO_MS), `lệch (ms) theo clip: ${lech.join(', ')}`).toBe(true)
    // The sprite holds exactly the clips: nothing left over past the last one.
    expect(Math.abs((mau.length * 1000) / SR - (ra.files[0] as { ms: number }).ms)).toBeLessThanOrEqual(50)
  }, 60_000)
})
