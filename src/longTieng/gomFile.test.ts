import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { gomFile, LoiGom, type Clip } from './gomFile.js'

const THU_MUC_TAM = '/tmp/gom'

function clip(i: number, tep: string, durMs: number, playStart = i * 1000, playDur = durMs): Clip {
  // batDauMs deliberately differs from playStart: the manifest must carry the source row's start, not the play time.
  return { i, tep, durMs, playStart, playDur, batDauMs: playStart + 7, heSo: i === 0 ? 1 : 1.5, tocDoVideo: i === 0 ? 1 : 0.75 }
}

describe('gomFile — nhóm nhỏ, một file', () => {
  it('hai đoạn vừa trần → một file, offset tích luỹ, thứ tự segment giữ nguyên', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const kichThuocTep = vi.fn().mockResolvedValue(100)
    const clips = [clip(0, '/src/a.m4a', 1000), clip(1, '/src/b.m4a', 2000)]

    const ra = await gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep, tranBytes: 9000 })

    expect(ra.files).toEqual([{ tep: join(THU_MUC_TAM, 'sprite-0.m4a'), ms: 3000 }])
    expect(ra.segments).toEqual([
      { i: 0, file: 0, offset: 0, dur: 1000, playStart: clips[0]!.playStart, playDur: clips[0]!.playDur, batDauMs: clips[0]!.batDauMs, heSo: clips[0]!.heSo, tocDoVideo: clips[0]!.tocDoVideo },
      { i: 1, file: 0, offset: 1000, dur: 2000, playStart: clips[1]!.playStart, playDur: clips[1]!.playDur, batDauMs: clips[1]!.batDauMs, heSo: clips[1]!.heSo, tocDoVideo: clips[1]!.tocDoVideo },
    ])
    expect(chay).toHaveBeenCalledTimes(1)
    expect(kichThuocTep).toHaveBeenCalledTimes(1)
    expect(kichThuocTep).toHaveBeenCalledWith(join(THU_MUC_TAM, 'sprite-0.m4a'))
  })

  it('offset tích luỹ đúng cho ba đoạn trong cùng một file', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const kichThuocTep = vi.fn().mockResolvedValue(100)
    const clips = [clip(0, '/src/a.m4a', 1000), clip(1, '/src/b.m4a', 2000), clip(2, '/src/c.m4a', 1500)]

    const ra = await gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep, tranBytes: 9000 })

    expect(ra.files).toEqual([{ tep: join(THU_MUC_TAM, 'sprite-0.m4a'), ms: 4500 }])
    expect(ra.segments.map((s) => s.offset)).toEqual([0, 1000, 3000])
    expect(ra.segments.every((s) => s.file === 0)).toBe(true)
  })
})

describe('gomFile — argv chính xác', () => {
  it('mỗi clip là một input, cắt đúng durMs mẫu rồi nối bằng concat filter', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const kichThuocTep = vi.fn().mockResolvedValue(100)
    // A path with a quote goes through argv untouched: no list file to escape it in.
    const clips = [clip(0, "/src/John's Video/clip0.m4a", 1013), clip(1, '/src/b.m4a', 777)]

    await gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep, tranBytes: 9000 })

    expect(chay).toHaveBeenCalledWith('ffmpeg', [
      '-y', '-xerror', '-i', "/src/John's Video/clip0.m4a", '-i', '/src/b.m4a',
      '-filter_complex',
      '[0:a]aresample=24000,apad=whole_len=24312,atrim=end_sample=24312[a0];'
        + '[1:a]aresample=24000,apad=whole_len=18648,atrim=end_sample=18648[a1];'
        + '[a0][a1]concat=n=2:v=0:a=1[ra]',
      '-map', '[ra]',
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000',
      '-fflags', '+bitexact', '-map_metadata', '-1',
      join(THU_MUC_TAM, 'sprite-0.m4a'),
    ])
  })
})

describe('gomFile — nhóm vượt trần, tách hai file', () => {
  it('nhóm 2 đoạn vượt trần → tách thành hai file, mỗi file một đoạn', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const clips = [clip(0, '/src/a.m4a', 1000), clip(1, '/src/b.m4a', 2000)]
    const kichThuoc: Record<string, number> = {
      [join(THU_MUC_TAM, 'sprite-0.m4a')]: 200, // whole group — oversized
      [join(THU_MUC_TAM, 'sprite-1.m4a')]: 50, // clip 0 alone
      [join(THU_MUC_TAM, 'sprite-2.m4a')]: 60, // clip 1 alone
    }
    const kichThuocTep = vi.fn(async (p: string) => kichThuoc[p] as number)

    const ra = await gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep, tranBytes: 100 })

    expect(ra.files).toEqual([
      { tep: join(THU_MUC_TAM, 'sprite-1.m4a'), ms: 1000 },
      { tep: join(THU_MUC_TAM, 'sprite-2.m4a'), ms: 2000 },
    ])
    expect(ra.segments).toEqual([
      { i: 0, file: 0, offset: 0, dur: 1000, playStart: clips[0]!.playStart, playDur: clips[0]!.playDur, batDauMs: clips[0]!.batDauMs, heSo: clips[0]!.heSo, tocDoVideo: clips[0]!.tocDoVideo },
      { i: 1, file: 1, offset: 0, dur: 2000, playStart: clips[1]!.playStart, playDur: clips[1]!.playDur, batDauMs: clips[1]!.batDauMs, heSo: clips[1]!.heSo, tocDoVideo: clips[1]!.tocDoVideo },
    ])
    expect(chay).toHaveBeenCalledTimes(3)
    expect(kichThuocTep).toHaveBeenCalledTimes(3)
  })

  it('tách ba tầng (4 đoạn → 2 → 1+1 ở một nhánh), thứ tự segment giữ nguyên theo input', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const clips = [
      clip(0, '/src/a.m4a', 1000),
      clip(1, '/src/b.m4a', 1000),
      clip(2, '/src/c.m4a', 1000),
      clip(3, '/src/d.m4a', 1000),
    ]
    const kichThuoc: Record<string, number> = {
      [join(THU_MUC_TAM, 'sprite-0.m4a')]: 999, // [A,B,C,D] — oversized
      [join(THU_MUC_TAM, 'sprite-1.m4a')]: 10, // [A,B] — fits
      [join(THU_MUC_TAM, 'sprite-2.m4a')]: 999, // [C,D] — oversized
      [join(THU_MUC_TAM, 'sprite-3.m4a')]: 10, // [C] — fits
      [join(THU_MUC_TAM, 'sprite-4.m4a')]: 10, // [D] — fits
    }
    const kichThuocTep = vi.fn(async (p: string) => kichThuoc[p] as number)

    const ra = await gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep, tranBytes: 100 })

    expect(ra.files.map((f) => f.tep)).toEqual([
      join(THU_MUC_TAM, 'sprite-1.m4a'),
      join(THU_MUC_TAM, 'sprite-3.m4a'),
      join(THU_MUC_TAM, 'sprite-4.m4a'),
    ])
    expect(ra.segments.map((s) => s.i)).toEqual([0, 1, 2, 3])
    expect(ra.segments.map((s) => s.file)).toEqual([0, 0, 1, 2])
    expect(chay).toHaveBeenCalledTimes(5)
  })
})

describe('gomFile — một đoạn vượt trần', () => {
  it('một đoạn duy nhất vượt trần → throw LoiGom, không tách được nữa', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const kichThuocTep = vi.fn().mockResolvedValue(999)
    const clips = [clip(0, '/src/a.m4a', 1000)]

    await expect(
      gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep, tranBytes: 100 }),
    ).rejects.toBeInstanceOf(LoiGom)
  })

  it('tranBytes mặc định là 9*1024*1024 khi không truyền', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const kichThuocTep = vi.fn().mockResolvedValue(9 * 1024 * 1024 + 1)
    const clips = [clip(0, '/src/a.m4a', 1000)]

    await expect(
      gomFile(clips, { thuMucTam: THU_MUC_TAM, chay, kichThuocTep }),
    ).rejects.toThrow(`Một đoạn âm vượt trần ${9 * 1024 * 1024} byte — video quá dài để tách`)
  })
})

describe('gomFile — đầu vào rỗng', () => {
  it('không có đoạn nào → trả rỗng, không gọi ffmpeg', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const kichThuocTep = vi.fn()

    const ra = await gomFile([], { thuMucTam: THU_MUC_TAM, chay, kichThuocTep })

    expect(ra).toEqual({ files: [], segments: [] })
    expect(chay).not.toHaveBeenCalled()
    expect(kichThuocTep).not.toHaveBeenCalled()
  })
})
