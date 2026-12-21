import { describe, expect, it, vi } from 'vitest'
import { doThoiLuongMs, doiTocDo, ghepMenhDe, ghiClip, lamSachClip, PHIEN_BAN_LAM_SACH, type FsClip } from './amThanh.js'

function taoFsGia(): { fs: FsClip; goi: string[] } {
  const goi: string[] = []
  return {
    goi,
    fs: {
      mkdir: vi.fn(async (p: string) => {
        goi.push(`mkdir ${p}`)
        return undefined
      }),
      writeFile: vi.fn(async (p: string) => {
        goi.push(`write ${p}`)
      }),
      rename: vi.fn(async (a: string, b: string) => {
        goi.push(`rename ${a} -> ${b}`)
      }),
      rm: vi.fn(async (p: string) => {
        goi.push(`rm ${p}`)
      }),
    },
  }
}

// Temp names carry the pid and a UUID so two writers of the same target (same text in two rows,
// or two worker processes sharing a cache) can never clobber or delete each other's temp file.
const RE_TMP = (ra: string, duoi: string): RegExp => new RegExp(`^${ra.replace(/[.]/g, '\\.')}\\.${process.pid}\\.[0-9a-f-]{36}\\.tmp\\.${duoi}$`)

describe('ghiClip', () => {
  it('mkdir đệ quy → ghi tmp.aac → ffmpeg -c copy sang tmp.m4a → rename → rm tmp, đúng thứ tự, tên tạm duy nhất', async () => {
    const { fs, goi } = taoFsGia()
    const chay = vi.fn(async (file: string, args: readonly string[]) => {
      goi.push(`${file} ${args.join(' ')}`)
      return { stdout: '' }
    })
    const ra = '/cache/vid/tts/abc.m4a'
    await ghiClip(new Uint8Array([1, 2, 3]), 'aac', ra, chay, fs)
    const args = chay.mock.calls[0]?.[1] as string[]
    const tmpAac = args[2] as string
    const tmpM4a = args[5] as string
    expect(tmpAac).toMatch(RE_TMP(ra, 'aac'))
    expect(tmpM4a).toMatch(RE_TMP(ra, 'm4a'))
    expect(chay).toHaveBeenCalledWith('ffmpeg', ['-y', '-i', tmpAac, '-c', 'copy', tmpM4a])
    expect(fs.mkdir).toHaveBeenCalledWith('/cache/vid/tts', { recursive: true })
    expect(fs.writeFile).toHaveBeenCalledWith(tmpAac, new Uint8Array([1, 2, 3]))
    expect(goi).toEqual([
      'mkdir /cache/vid/tts',
      `write ${tmpAac}`,
      `ffmpeg -y -i ${tmpAac} -c copy ${tmpM4a}`,
      `rename ${tmpM4a} -> ${ra}`,
      `rm ${tmpAac}`,
    ])
  })

  it('hai lần ghi cùng đích → hai bộ tên tạm khác nhau', async () => {
    const { fs } = taoFsGia()
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    const ra = '/cache/vid/tts/abc.m4a'
    await ghiClip(new Uint8Array([1]), 'aac', ra, chay, fs)
    await ghiClip(new Uint8Array([1]), 'aac', ra, chay, fs)
    const tmp1 = (chay.mock.calls[0]?.[1] as string[])[2]
    const tmp2 = (chay.mock.calls[1]?.[1] as string[])[2]
    expect(tmp1).not.toBe(tmp2)
  })

  it('ffmpeg hỏng → ném lỗi, không rename, vẫn dọn cả hai tệp tạm', async () => {
    const { fs } = taoFsGia()
    const chay = vi.fn().mockRejectedValue(new Error('ffmpeg exit 1'))
    const ra = '/cache/vid/tts/abc.m4a'
    await expect(ghiClip(new Uint8Array([1]), 'aac', ra, chay, fs)).rejects.toThrow('ffmpeg exit 1')
    expect(fs.rename).not.toHaveBeenCalled()
    const daXoa = (fs.rm as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)
    expect(daXoa).toHaveLength(2)
    expect(daXoa.some((p) => RE_TMP(ra, 'm4a').test(p))).toBe(true)
    expect(daXoa.some((p) => RE_TMP(ra, 'aac').test(p))).toBe(true)
  })

  it('wav (VieNeu) → ghi tmp.wav → ffmpeg re-encode aac 48k mono 24 kHz sang tmp.m4a → rename → rm tmp', async () => {
    const { fs, goi } = taoFsGia()
    const chay = vi.fn(async (file: string, args: readonly string[]) => {
      goi.push(`${file} ${args.join(' ')}`)
      return { stdout: '' }
    })
    const ra = '/cache/vid/tts/abc.m4a'
    await ghiClip(new Uint8Array([7, 8]), 'wav', ra, chay, fs)
    const args = chay.mock.calls[0]?.[1] as string[]
    const tmpWav = args[2] as string
    const tmpM4a = args[args.length - 1] as string
    expect(tmpWav).toMatch(RE_TMP(ra, 'wav'))
    expect(tmpM4a).toMatch(RE_TMP(ra, 'm4a'))
    expect(chay).toHaveBeenCalledWith('ffmpeg', ['-y', '-i', tmpWav, '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000', tmpM4a])
    expect(goi).toEqual([
      'mkdir /cache/vid/tts',
      `write ${tmpWav}`,
      `ffmpeg -y -i ${tmpWav} -c:a aac -b:a 48k -ac 1 -ar 24000 ${tmpM4a}`,
      `rename ${tmpM4a} -> ${ra}`,
      `rm ${tmpWav}`,
    ])
  })
})

describe('doThoiLuongMs', () => {
  it('gọi ffprobe với argv đúng, phân tích giây → ms (làm tròn)', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '12.345\n' })
    await expect(doThoiLuongMs('/tmp/a.m4a', chay)).resolves.toBe(12345)
    expect(chay).toHaveBeenCalledWith('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', '/tmp/a.m4a',
    ])
  })

  it('stdout không phải số → throw', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: 'N/A\n' })
    await expect(doThoiLuongMs('/tmp/a.m4a', chay)).rejects.toThrow()
  })

  it('stdout rỗng hoặc toàn khoảng trắng → throw (Number(\'\') === 0 không được coi là thời lượng hợp lệ)', async () => {
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    await expect(doThoiLuongMs('/tmp/a.m4a', chay)).rejects.toThrow()
    const chay2 = vi.fn().mockResolvedValue({ stdout: '   \n' })
    await expect(doThoiLuongMs('/tmp/a.m4a', chay2)).rejects.toThrow()
  })
})

describe('doiTocDo', () => {
  it('ffmpeg atempo ghi vào tên tạm duy nhất rồi rename sang đích (không bao giờ ghi thẳng vào đích)', async () => {
    const { fs, goi } = taoFsGia()
    const chay = vi.fn(async (file: string, args: readonly string[]) => {
      goi.push(`${file} ${args.join(' ')}`)
      return { stdout: '' }
    })
    await doiTocDo('/tmp/in.m4a', '/tmp/out.m4a', 1.5, chay, fs)
    const args = chay.mock.calls[0]?.[1] as string[]
    const tmp = args[args.length - 1] as string
    expect(tmp).toMatch(RE_TMP('/tmp/out.m4a', 'm4a'))
    expect(chay).toHaveBeenCalledWith('ffmpeg', [
      '-y', '-i', '/tmp/in.m4a',
      '-filter:a', 'atempo=1.5',
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000',
      tmp,
    ])
    expect(goi).toEqual([`ffmpeg ${args.join(' ')}`, `rename ${tmp} -> /tmp/out.m4a`])
  })

  it('ffmpeg hỏng → ném lỗi, không rename, dọn tệp tạm', async () => {
    const { fs } = taoFsGia()
    const chay = vi.fn().mockRejectedValue(new Error('ffmpeg exit 1'))
    await expect(doiTocDo('/tmp/in.m4a', '/tmp/out.m4a', 1.5, chay, fs)).rejects.toThrow('ffmpeg exit 1')
    expect(fs.rename).not.toHaveBeenCalled()
    expect(fs.rm).toHaveBeenCalledTimes(1)
    expect((fs.rm as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toMatch(RE_TMP('/tmp/out.m4a', 'm4a'))
  })

  it('heSo ngoài [0.5, 2] → throw, không gọi ffmpeg', async () => {
    const { fs } = taoFsGia()
    const chay = vi.fn()
    await expect(doiTocDo('/tmp/in.m4a', '/tmp/out.m4a', 0.4, chay, fs)).rejects.toThrow()
    await expect(doiTocDo('/tmp/in.m4a', '/tmp/out.m4a', 2.1, chay, fs)).rejects.toThrow()
    expect(chay).not.toHaveBeenCalled()
  })

  it('heSo đúng biên 0.5 và 2 → không throw', async () => {
    const { fs } = taoFsGia()
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    await expect(doiTocDo('/tmp/in.m4a', '/tmp/out.m4a', 0.5, chay, fs)).resolves.toBeUndefined()
    await expect(doiTocDo('/tmp/in.m4a', '/tmp/out.m4a', 2, chay, fs)).resolves.toBeUndefined()
    expect(chay).toHaveBeenCalledTimes(2)
  })
})

describe('lamSachClip', () => {
  function taoFsLamSach(): { fs: Pick<FsClip, 'rename' | 'rm'>; goi: string[] } {
    const goi: string[] = []
    return {
      goi,
      fs: {
        rename: vi.fn(async (a: string, b: string) => {
          goi.push(`rename ${a} -> ${b}`)
        }),
        rm: vi.fn(async (p: string) => {
          goi.push(`rm ${p}`)
        }),
      },
    }
  }

  const lat = 'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.03'
  const CAT = `${lat},areverse,${lat},areverse`
  // -1.5 dBFS as a linear sample level.
  const GIOI_HAN = 'alimiter=limit=0.841:attack=5:release=50:level=disabled'
  const dung = (i: string, tp: string): string => `[Parsed_loudnorm_0 @ 0x1]\n{\n\t"input_i" : "${i}",\n\t"input_tp" : "${tp}",\n\t"input_lra" : "0.00"\n}\n`
  // Pass 1 answers with the loudnorm JSON on stderr; pass 2 has nothing to say.
  function chayDo(i: string, tp: string) {
    return vi.fn(async (_f: string, args: readonly string[]) => (args.includes('-f') ? { stdout: '', stderr: dung(i, tp) } : { stdout: '' }))
  }

  it('hai lượt ffmpeg: đo loudnorm (JSON ở stderr) rồi áp volume=gain dB + alimiter, mã hoá như mọi clip, tên tạm rồi rename → true', async () => {
    expect(PHIEN_BAN_LAM_SACH).toBe(3)
    const { fs, goi } = taoFsLamSach()
    const chay = chayDo('-30.00', '-12.00')
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, async () => 900, fs)).resolves.toBe(true)
    expect(chay).toHaveBeenCalledTimes(2)
    expect(chay.mock.calls[0]).toEqual(['ffmpeg', [
      '-y', '-i', '/c/h.m4a',
      '-af', `${CAT},loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json`,
      '-f', 'null', '-',
    ]])
    const args = chay.mock.calls[1]?.[1] as string[]
    const tmp = args[args.length - 1] as string
    expect(tmp).toMatch(RE_TMP('/c/h-s2.m4a', 'm4a'))
    // gain = -16 - (-30): the limiter, not a lower gain, keeps the peak under -1.5 dBFS.
    expect(chay.mock.calls[1]).toEqual(['ffmpeg', [
      '-y', '-i', '/c/h.m4a',
      '-af', `${CAT},volume=14dB,${GIOI_HAN}`,
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000',
      tmp,
    ]])
    expect(goi).toEqual([`rename ${tmp} -> /c/h-s2.m4a`])
  })

  // Capping the gain at the peak left peaky TTS lines up to 4.5 dB under the target (136/163 clips
  // on IFNum8_oAD8, 2026-10-23), so neighbouring lines alternated loud and quiet.
  it('gain luôn đưa về -16 LUFS kể cả khi đỉnh đã sát 0 dB; âm (giảm) khi clip quá to', async () => {
    const { fs } = taoFsLamSach()
    const chay = chayDo('-19.27', '-0.20')
    await lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, async () => 900, fs)
    expect(chay.mock.calls[1]?.[1] as string[]).toContain(`${CAT},volume=3.27dB,${GIOI_HAN}`)
    const chay2 = chayDo('-10.00', '-0.50')
    await lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay2, async () => 900, fs)
    expect(chay2.mock.calls[1]?.[1] as string[]).toContain(`${CAT},volume=-6dB,${GIOI_HAN}`)
  })

  it.each(['-inf', 'inf', 'nan', ''])('input_i=%j (clip im lặng) → false, không chạy lượt áp, không ghi tệp -s', async (i) => {
    const { fs } = taoFsLamSach()
    const chay = chayDo(i, '-inf')
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, async () => 900, fs)).resolves.toBe(false)
    expect(chay).toHaveBeenCalledTimes(1)
    expect(fs.rename).not.toHaveBeenCalled()
  })

  it('lượt đo không in JSON → ném lỗi rõ ràng', async () => {
    const { fs } = taoFsLamSach()
    const chay = vi.fn().mockResolvedValue({ stdout: '', stderr: 'nothing' })
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, async () => 900, fs)).rejects.toThrow(/loudnorm/)
  })

  it('cắt xong đúng 100 ms → vẫn là clip đã làm sạch', async () => {
    const { fs } = taoFsLamSach()
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chayDo('-20', '-5'), async () => 100, fs)).resolves.toBe(true)
    expect(fs.rename).toHaveBeenCalledTimes(1)
  })

  it('cắt xong dưới 100 ms → false, KHÔNG ghi tệp -s (người gọi dùng clip gốc), dọn tệp tạm', async () => {
    const { fs, goi } = taoFsLamSach()
    const chay = chayDo('-20', '-5')
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, async () => 99, fs)).resolves.toBe(false)
    const tmp = (chay.mock.calls[1]?.[1] as string[]).at(-1) as string
    expect(goi).toEqual([`rm ${tmp}`])
  })

  // A fully silent clip trims to zero samples: ffmpeg exits 0 but ffprobe prints `N/A`
  // (reproduced with a 1 s anullsrc on ffmpeg 9.0), so the probe throws.
  it('clip im lặng hoàn toàn (ffprobe không đọc được thời lượng sau khi cắt) → false, không ném', async () => {
    const { fs, goi } = taoFsLamSach()
    const chay = chayDo('-20', '-5')
    const doThoiLuong = vi.fn().mockRejectedValue(new Error('ffprobe: không đọc được thời lượng'))
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, doThoiLuong, fs)).resolves.toBe(false)
    expect(fs.rename).not.toHaveBeenCalled()
    expect(goi).toHaveLength(1)
  })

  it('ffmpeg hỏng → ném lỗi (task fail theo đường ffmpeg sẵn có), không rename, dọn tệp tạm', async () => {
    const { fs } = taoFsLamSach()
    const chay = vi.fn().mockRejectedValue(new Error('ffmpeg exit 1'))
    await expect(lamSachClip('/c/h.m4a', '/c/h-s2.m4a', chay, async () => 900, fs)).rejects.toThrow('ffmpeg exit 1')
    expect(fs.rename).not.toHaveBeenCalled()
    expect(fs.rm).toHaveBeenCalledTimes(1)
  })
})

describe('ghepMenhDe', () => {
  it('mỗi mệnh đề một -i; khoảng lặng trước mỗi mệnh đề = adelay; nối bằng concat, cùng tham số mã hoá', async () => {
    const { fs, goi } = taoFsGia()
    const chay = vi.fn().mockResolvedValue({ stdout: '' })
    await ghepMenhDe(
      [
        { tep: '/c/a.m4a', batDauMs: 0, durMs: 800 },
        { tep: '/c/b.m4a', batDauMs: 1000, durMs: 1700 },
        { tep: '/c/c.m4a', batDauMs: 2750, durMs: 300 },
      ],
      '/c/ghep.m4a',
      chay,
      fs,
    )
    const args = chay.mock.calls[0]?.[1] as string[]
    const tmp = args[args.length - 1] as string
    expect(tmp).toMatch(RE_TMP('/c/ghep.m4a', 'm4a'))
    expect(chay).toHaveBeenCalledWith('ffmpeg', [
      '-y', '-i', '/c/a.m4a', '-i', '/c/b.m4a', '-i', '/c/c.m4a',
      '-filter_complex', '[0:a]adelay=0[d0];[1:a]adelay=200[d1];[2:a]adelay=50[d2];[d0][d1][d2]concat=n=3:v=0:a=1[ra]',
      '-map', '[ra]',
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000',
      tmp,
    ])
    expect(goi).toEqual([`rename ${tmp} -> /c/ghep.m4a`])
  })

  it('ffmpeg hỏng → ném lỗi, không rename, dọn tệp tạm', async () => {
    const { fs } = taoFsGia()
    const chay = vi.fn().mockRejectedValue(new Error('ffmpeg exit 1'))
    await expect(ghepMenhDe([{ tep: '/c/a.m4a', batDauMs: 0, durMs: 1 }], '/c/g.m4a', chay, fs)).rejects.toThrow('ffmpeg exit 1')
    expect(fs.rename).not.toHaveBeenCalled()
    expect(fs.rm).toHaveBeenCalledTimes(1)
  })
})
