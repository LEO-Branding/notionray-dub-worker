import { basename, dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Doan } from '../bang.js'
import { LoiKhach, type AgentTask, type Khach } from '../khach.js'
import { LoiTts } from './tts.js'
import { LoiGom, type Clip, type FileRa, type SegmentRa } from './gomFile.js'
import { chayLongTieng, type ChayLongTiengDeps } from './chayLongTieng.js'
import { khopThoiLuong } from './khopThoiLuong.js'

const VIDEO_ID = 'dQw4w9WgXcQ'
const TAO_LUC = '2026-09-20T12:00:00.000Z'

function taoTask(duLieu: Record<string, unknown> | null): AgentTask {
  return {
    id: 't1',
    loai: 'long_tieng',
    pageId: 'p1',
    prompt: '',
    duLieu,
    trangThai: 'cho',
    loi: null,
    createdAt: '2026-09-19T00:00:00.000Z',
  }
}

// Two data rows: both stay under budget so khopThoiLuong (the real, un-mocked function) yields
// heSo 1 for each — keeps the happy-path scenario free of speed-adjustment side effects.
function markdownVoiBang(): string {
  return [
    '```youtube',
    JSON.stringify({ videoId: VIDEO_ID }),
    '```',
    '',
    '## Phụ đề',
    '',
    '| Thời gian | Gốc | Tiếng Việt |',
    '| --- | --- | --- |',
    '| 00:00.0–00:01.0 | Hello | Xin chào |',
    '| 00:02.0–00:03.5 | Bye | Tạm biệt |',
  ].join('\n')
}

function taoFakeKhach(over: Partial<Khach> = {}): Khach {
  return {
    layTasksCho: vi.fn(),
    nhan: vi.fn(),
    xong: vi.fn(),
    loi: vi.fn(),
    docTrang: vi.fn(async () => ({ markdown: markdownVoiBang() })),
    taiFile: vi.fn(async (ten: string) => ({ id: `id-${ten}`, url: `/api/files/id-${ten}` })),
    dayGiongLocal: vi.fn(),
    tienDo: vi.fn(async () => 'ok' as const),
    ...over,
  }
}

function taoDeps(over: Partial<ChayLongTiengDeps> = {}): ChayLongTiengDeps {
  return {
    khach: taoFakeKhach(),
    sinhTts: vi.fn(async () => [
      { i: 0, tep: '/cache/v/tts/h0.m4a' },
      { i: 1, tep: '/cache/v/tts/h1.m4a' },
    ]),
    doThoiLuongMs: vi.fn(async (tep: string) => (tep.includes('h0') ? 1000 : 800)),
    doiTocDo: vi.fn(async () => undefined),
    lamSach: vi.fn(async () => true),
    ghep: vi.fn(async () => undefined),
    gomFile: vi.fn(async (): Promise<{ files: FileRa[]; segments: SegmentRa[] }> => ({
      files: [{ tep: '/tmp/sprite-0.m4a', ms: 1700 }],
      segments: [
        { i: 0, file: 0, offset: 0, dur: 900, playStart: 0, playDur: 900, batDauMs: 0, heSo: 1, tocDoVideo: 1 },
        { i: 1, file: 0, offset: 900, dur: 800, playStart: 2000, playDur: 800, batDauMs: 2000, heSo: 1, tocDoVideo: 1 },
      ],
    })),
    docTep: vi.fn(async () => new Uint8Array([1, 2, 3])),
    coTep: vi.fn(async () => false),
    coGiongLocal: (id: string) => id === 'local:lan-ab12',
    thuMucTam: '/tmp/dub',
    log: vi.fn(),
    now: () => new Date(TAO_LUC),
    ...over,
  }
}

describe('chayLongTieng — validate đầu vào', () => {
  it('videoId thiếu hoặc sai dạng → thongBao, không gọi docTrang', async () => {
    const d = taoDeps()
    await expect(chayLongTieng(taoTask(null), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    await expect(chayLongTieng(taoTask({ giong: 'alloy' }), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    await expect(chayLongTieng(taoTask({ videoId: 'quangan' }), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    expect(d.khach.docTrang).not.toHaveBeenCalled()
  })

  it('giong không nằm trong whitelist → thongBao, không gọi docTrang', async () => {
    const d = taoDeps()
    await expect(
      chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'robot' }), d),
    ).resolves.toEqual({ thongBao: 'Giọng không hợp lệ hoặc đã ngừng hỗ trợ — chọn giọng OpenAI hoặc giọng local' })
    await expect(
      chayLongTieng(taoTask({ videoId: VIDEO_ID }), d),
    ).resolves.toEqual({ thongBao: 'Giọng không hợp lệ' })
    expect(d.khach.docTrang).not.toHaveBeenCalled()
  })

  it('giọng local không có trong kho → thongBao chính xác, không gọi docTrang và sinhTts', async () => {
    const d = taoDeps()
    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'local:da-xoa-zz99' }), d)).resolves.toEqual({
      thongBao: 'Giọng local không có trong kho',
    })
    expect(d.khach.docTrang).not.toHaveBeenCalled()
    expect(d.sinhTts).not.toHaveBeenCalled()
  })

  it('kho giọng hỏng + giọng local → thongBao nêu kho hỏng; giọng OpenAI vẫn qua', async () => {
    const d = taoDeps({ khoHong: () => 'giong.json hỏng (x): y' })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'local:lan-ab12' }), d)
    expect(r).toEqual({ thongBao: 'TTS local không dùng được — kho giọng giong.json bị hỏng, nhờ chủ máy kiểm tra tệp' })
    expect(d.khach.docTrang).not.toHaveBeenCalled()
    expect(d.sinhTts).not.toHaveBeenCalled()
    const ok = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(ok).toHaveProperty('markdown')
  })

  it('giọng local có trong kho → qua validate, sinhTts nhận đúng id', async () => {
    const d = taoDeps()
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'local:lan-ab12' }), d)
    expect(r).toHaveProperty('markdown')
    expect(d.sinhTts).toHaveBeenCalledWith(expect.anything(), 'local:lan-ab12', VIDEO_ID)
  })

  // A task queued with an unsupported voice must say so, never fall back to another voice.
  it('giọng không còn hỗ trợ → thongBao ngừng hỗ trợ, không gọi docTrang và sinhTts', async () => {
    const d = taoDeps()
    for (const giong of ['giong-khong-ho-tro', 'giong_la_khac']) {
      await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong }), d)).resolves.toEqual({ thongBao: 'Giọng không hợp lệ hoặc đã ngừng hỗ trợ — chọn giọng OpenAI hoặc giọng local' })
    }
    expect(d.khach.docTrang).not.toHaveBeenCalled()
    expect(d.sinhTts).not.toHaveBeenCalled()
  })
})

describe('chayLongTieng — happy path', () => {
  it('sinh đúng manifest, files từ taiFile, segments từ gomFile, markdown đúng khuôn', async () => {
    const d = taoDeps()

    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    const manifest = {
      videoId: VIDEO_ID,
      giong: 'alloy',
      taoLuc: TAO_LUC,
      phienBan: 3,
      files: [{ id: 'id-dQw4w9WgXcQ-1.m4a', url: '/api/files/id-dQw4w9WgXcQ-1.m4a', ms: 1700 }],
      segments: [
        { i: 0, file: 0, offset: 0, dur: 900, playStart: 0, playDur: 900, batDauMs: 0, heSo: 1, tocDoVideo: 1 },
        { i: 1, file: 0, offset: 900, dur: 800, playStart: 2000, playDur: 800, batDauMs: 2000, heSo: 1, tocDoVideo: 1 },
      ],
    }
    expect(r).toEqual({
      markdown: '## Lồng tiếng\n\n```dubtrack\n' + JSON.stringify(manifest) + '\n```\n',
    })

    // Both segments stayed under budget (heSo 1) — no speed adjustment, no re-measure.
    expect(d.doiTocDo).not.toHaveBeenCalled()
    expect(d.doThoiLuongMs).toHaveBeenCalledTimes(2)
    expect(d.gomFile).toHaveBeenCalledWith(
      [
        { i: 0, tep: '/cache/v/tts/h0-s3.m4a', durMs: 1000, playStart: 0, playDur: 1000, batDauMs: 0, heSo: 1, tocDoVideo: 1 },
        { i: 1, tep: '/cache/v/tts/h1-s3.m4a', durMs: 800, playStart: 2000, playDur: 800, batDauMs: 2000, heSo: 1, tocDoVideo: 1 },
      ],
      '/tmp/dub',
    )
    // Every raw TTS clip is cleaned into a cached `-s<version>` sibling before it is measured.
    expect(d.lamSach).toHaveBeenCalledWith('/cache/v/tts/h0.m4a', '/cache/v/tts/h0-s3.m4a')
    expect(d.lamSach).toHaveBeenCalledWith('/cache/v/tts/h1.m4a', '/cache/v/tts/h1-s3.m4a')
    expect(d.khach.taiFile).toHaveBeenCalledWith('dQw4w9WgXcQ-1.m4a', new Uint8Array([1, 2, 3]), 'audio/mp4', 't1')
  })
})

describe('chayLongTieng — không có bảng phụ đề', () => {
  it('trang không có fence youtube khớp videoId → thongBao', async () => {
    const d = taoDeps({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: '# Trang trống' })) }) })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'Trang chưa có bảng phụ đề cho video này',
    })
    expect(d.sinhTts).not.toHaveBeenCalled()
  })

  it('có fence và bảng nhưng không có dòng dữ liệu nào → thongBao', async () => {
    const markdown = [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
    ].join('\n')
    const d = taoDeps({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown })) }) })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'Trang chưa có bảng phụ đề cho video này',
    })
  })
})

describe('chayLongTieng — tăng tốc khi vượt budget', () => {
  it('heSo > 1 → gọi doiTocDo với đường dẫn -x<heSo>, đo lại thời lượng file đã tăng tốc', async () => {
    const markdown = [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | Hello | Xin chào |',
    ].join('\n')
    const d = taoDeps({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown })) }),
      sinhTts: vi.fn(async () => [{ i: 0, tep: '/cache/v/tts/hash0.m4a' }]),
      // amMs 2000 vs budget (ketThucMs 1000 - playStart 0 - GAP 50 = 950): r > 2 → heSo 1.5 over a 0.75 video
      doThoiLuongMs: vi.fn(async (tep: string) => (tep === '/cache/v/tts/hash0-s3.m4a' ? 2000 : 1330)),
      gomFile: vi.fn(async () => ({
        files: [{ tep: '/tmp/sprite-0.m4a', ms: 1330 }],
        segments: [{ i: 0, file: 0, offset: 0, dur: 1330, playStart: 0, playDur: 1000, batDauMs: 0, heSo: 1.5, tocDoVideo: 0.75 }],
      })),
    })

    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(d.coTep).toHaveBeenCalledWith('/cache/v/tts/hash0-s3-x1.5.m4a')
    expect(d.doiTocDo).toHaveBeenCalledWith('/cache/v/tts/hash0-s3.m4a', '/cache/v/tts/hash0-s3-x1.5.m4a', 1.5)
    expect(d.doThoiLuongMs).toHaveBeenCalledWith('/cache/v/tts/hash0-s3-x1.5.m4a')
    expect(d.gomFile).toHaveBeenCalledWith(
      [{ i: 0, tep: '/cache/v/tts/hash0-s3-x1.5.m4a', durMs: 1330, playStart: 0, playDur: 1000, batDauMs: 0, heSo: 1.5, tocDoVideo: 0.75 }],
      '/tmp/dub',
    )
  })

  it('manifest ghi heSo trên mọi segment: 1.5 cho clip chạm trần, 1 cho clip vừa budget', async () => {
    const markdown = [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | Hello | Xin chào |',
      '| 00:01.0–00:02.0 | Bye | Tạm biệt |',
    ].join('\n')
    const d = taoDeps({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown })) }),
      sinhTts: vi.fn(async () => [
        { i: 0, tep: '/cache/v/tts/hash0.m4a' },
        { i: 1, tep: '/cache/v/tts/hash1.m4a' },
      ]),
      doThoiLuongMs: vi.fn(async (tep: string) => (tep === '/cache/v/tts/hash0-s3.m4a' ? 2000 : tep.includes('-x1.5') ? 1333 : 800)),
      // Echo gomFile: lets the test see what chayLongTieng put on each Clip end to end.
      gomFile: vi.fn(async (clips: readonly Clip[]) => ({
        files: [{ tep: '/tmp/sprite-0.m4a', ms: 2133 }],
        segments: clips.map((c) => ({ i: c.i, file: 0, offset: 0, dur: c.durMs, playStart: c.playStart, playDur: c.playDur, batDauMs: c.batDauMs, heSo: c.heSo, tocDoVideo: c.tocDoVideo })),
      })),
    })

    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    const json = (r as { markdown: string }).markdown.split('```dubtrack\n')[1]!.split('\n```')[0]!
    const segments = (JSON.parse(json) as { segments: { i: number; heSo: number }[] }).segments
    expect(segments.map((s) => [s.i, s.heSo])).toEqual([[0, 1.5], [1, 1]])
  })

  it('file -x<heSo> đã tồn tại (coTep true) → không gọi doiTocDo, vẫn đo lại thời lượng', async () => {
    const markdown = [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | Hello | Xin chào |',
    ].join('\n')
    const d = taoDeps({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown })) }),
      sinhTts: vi.fn(async () => [{ i: 0, tep: '/cache/v/tts/hash0.m4a' }]),
      doThoiLuongMs: vi.fn(async (tep: string) => (tep === '/cache/v/tts/hash0-s3.m4a' ? 2000 : 1330)),
      coTep: vi.fn(async () => true),
    })

    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(d.doiTocDo).not.toHaveBeenCalled()
    expect(d.doThoiLuongMs).toHaveBeenCalledWith('/cache/v/tts/hash0-s3-x1.5.m4a')
  })

  it('clip ngắn hơn slot ≥ 1 s → doiTocDo với heSo < 1, segment dùng clip đã kéo dài', async () => {
    const markdown = [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      '| 00:00.0–00:05.0 | Hello | Xin chào |',
    ].join('\n')
    const d = taoDeps({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown })) }),
      sinhTts: vi.fn(async () => [{ i: 0, tep: '/cache/v/tts/hash0.m4a' }]),
      // 3000 ms in a 4950 ms budget: r 0.606 → slowed to the 0.9 floor.
      doThoiLuongMs: vi.fn(async (tep: string) => (tep.includes('-x0.9') ? 3334 : 3000)),
    })

    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(d.doiTocDo).toHaveBeenCalledWith('/cache/v/tts/hash0-s3.m4a', '/cache/v/tts/hash0-s3-x0.9.m4a', 0.9)
    const clips = (d.gomFile as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Clip[]
    expect(clips).toEqual([expect.objectContaining({ tep: '/cache/v/tts/hash0-s3-x0.9.m4a', durMs: 3334, playDur: 3334, heSo: 0.9 })])
  })
})

describe('chayLongTieng — lỗi', () => {
  it('sinhTts ném LoiTts → thongBao là message của lỗi', async () => {
    const d = taoDeps({
      sinhTts: vi.fn(async () => {
        throw new LoiTts('OpenAI TTS quá tải sau 3 lần — thử lại sau')
      }),
    })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'OpenAI TTS quá tải sau 3 lần — thử lại sau',
    })
  })

  it('gomFile ném LoiGom → thongBao là message của lỗi', async () => {
    const d = taoDeps({
      gomFile: vi.fn(async () => {
        throw new LoiGom('Một đoạn âm vượt trần 9437184 byte — video quá dài để tách')
      }),
    })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'Một đoạn âm vượt trần 9437184 byte — video quá dài để tách',
    })
  })

  it('taiFile ném LoiKhach 413 quota-exceeded → thongBao nói hết hạn mức (không phải "vượt trần")', async () => {
    const d = taoDeps({
      khach: taoFakeKhach({
        taiFile: vi.fn(async () => {
          throw new LoiKhach('NotionRay trả về 413', 413, 'quota-exceeded')
        }),
      }),
    })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'Hết hạn mức lưu trữ tệp (413 quota-exceeded) — báo quản trị',
    })
  })

  it('taiFile ném LoiKhach 413 too-large (hoặc không có mã) → thongBao nêu mã', async () => {
    const taiFile = vi.fn(async () => {
      throw new LoiKhach('NotionRay trả về 413', 413, 'too-large')
    })
    const d = taoDeps({ khach: taoFakeKhach({ taiFile }) })
    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'Tệp âm bị từ chối (413 too-large) — báo quản trị',
    })
  })

  it('ffprobe không đọc được clip trong cache → xoá clip đó (lần sau tạo lại) rồi ném tiếp', async () => {
    const xoaTep = vi.fn(async () => undefined)
    const d = taoDeps({
      doThoiLuongMs: vi.fn(async (tep: string) => {
        if (tep.includes('h1')) throw new Error('ffprobe: không đọc được thời lượng của ' + tep)
        return 900
      }),
      xoaTep,
    })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).rejects.toThrow('ffprobe')
    expect(xoaTep).toHaveBeenCalledWith('/cache/v/tts/h1-s3.m4a')
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('clip cache hỏng'))
  })

  it('sinhTts bỏ qua hết (bảng toàn dòng trống) → thongBao, không gọi gomFile/taiFile', async () => {
    const d = taoDeps({ sinhTts: vi.fn(async () => []) })
    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'Bảng phụ đề không có dòng nào có nội dung để đọc',
    })
    expect(d.gomFile).not.toHaveBeenCalled()
    expect(d.khach.taiFile).not.toHaveBeenCalled()
  })

  it('LoiKhach khác 413 → thongBao là message của lỗi', async () => {
    const d = taoDeps({
      khach: taoFakeKhach({
        docTrang: vi.fn(async () => {
          throw new LoiKhach('NotionRay trả về 500', 500, null)
        }),
      }),
    })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).resolves.toEqual({
      thongBao: 'NotionRay trả về 500',
    })
  })

  it('lỗi khác (không phải LoiTts/LoiGom/LoiKhach) → ném ra ngoài, không bị nuốt', async () => {
    const loiLa = new Error('mạng đứt')
    const d = taoDeps({
      doThoiLuongMs: vi.fn(async () => {
        throw loiLa
      }),
    })

    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).rejects.toBe(loiLa)
  })
})

describe('chayLongTieng — mệnh đề, làm sạch, phienBan 2', () => {
  // One 3-second row whose source has a 1.2 s pause at 1500 ms, lined up with the comma.
  function markdownMotDongDai(): string {
    return [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      '| 00:00.0–00:03.0 | Hello there, my friends | Xin chào, các bạn. |',
    ].join('\n')
  }
  const TU = [
    { text: 'hello there', startMs: 0, endMs: 300 },
    { text: 'my friends', startMs: 1500, endMs: 2000 },
  ]

  function depsMenhDe(over: Partial<ChayLongTiengDeps> = {}): ChayLongTiengDeps {
    return taoDeps({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: markdownMotDongDai() })) }),
      layTu: vi.fn(async () => TU),
      sinhTts: vi.fn(async (doan: readonly Doan[]) => doan.map((x) => ({ i: x.i, tep: `/cache/v/tts/c${x.i}.m4a` }))),
      // The composed name is a hex hash that may itself contain "c0", so it is matched first.
      doThoiLuongMs: vi.fn(async (tep: string) => (tep.includes('ghep-') ? 2200 : tep.includes('c0') ? 1000 : 700)),
      gomFile: vi.fn(async (clips: readonly Clip[]) => ({
        files: [{ tep: '/tmp/sprite-0.m4a', ms: 2200 }],
        segments: clips.map((c) => ({ i: c.i, file: 0, offset: 0, dur: c.durMs, playStart: c.playStart, playDur: c.playDur, batDauMs: c.batDauMs, heSo: c.heSo, tocDoVideo: c.tocDoVideo })),
      })),
      ...over,
    })
  }

  it('dòng có neo → mỗi mệnh đề một đoạn tts, ghép thành MỘT clip; vẫn một segment cho một dòng', async () => {
    const d = depsMenhDe()
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(d.layTu).toHaveBeenCalledTimes(1)
    expect(d.layTu).toHaveBeenCalledWith(VIDEO_ID)
    const ttsVao = (d.sinhTts as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Doan[]
    expect(ttsVao.map((x) => [x.i, x.viet])).toEqual([[0, 'Xin chào,'], [1, 'các bạn.']])
    // Clause 1 sits at its anchor (1500 ms): clause 0 ends at 1000, well before it.
    const [phan, ra] = (d.ghep as ReturnType<typeof vi.fn>).mock.calls[0] as [{ tep: string; batDauMs: number; durMs: number }[], string]
    expect(phan).toEqual([
      { tep: '/cache/v/tts/c0-s3.m4a', batDauMs: 0, durMs: 1000 },
      { tep: '/cache/v/tts/c1-s3.m4a', batDauMs: 1500, durMs: 700 },
    ])
    expect(dirname(ra)).toBe(join('/cache/v/tts'))
    expect(basename(ra)).toMatch(/^ghep-[0-9a-f]{64}\.m4a$/)
    const manifest = JSON.parse((r as { markdown: string }).markdown.split('```dubtrack\n')[1]!.split('\n```')[0]!) as {
      phienBan: number
      segments: { i: number; dur: number; tocDoVideo: number }[]
    }
    expect(manifest.phienBan).toBe(3)
    expect(manifest.segments).toEqual([expect.objectContaining({ i: 0, dur: 2200, tocDoVideo: 1, heSo: 1 })])
  })

  it('clip ghép đã có trong cache → không ghép lại', async () => {
    const d = depsMenhDe({ coTep: vi.fn(async (p: string) => p.includes('ghep-')) })
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(d.ghep).not.toHaveBeenCalled()
  })

  it('layTu trả null (không lấy được word timing) → đọc cả dòng như cũ', async () => {
    const d = depsMenhDe({ layTu: vi.fn(async () => null) })
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    const ttsVao = (d.sinhTts as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Doan[]
    expect(ttsVao.map((x) => x.viet)).toEqual(['Xin chào, các bạn.'])
    expect(d.ghep).not.toHaveBeenCalled()
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('đọc cả dòng'))
  })

  it('không có layTu → mọi dòng đọc nguyên, segments mang tocDoVideo', async () => {
    const d = taoDeps()
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(d.ghep).not.toHaveBeenCalled()
    const manifest = JSON.parse((r as { markdown: string }).markdown.split('```dubtrack\n')[1]!.split('\n```')[0]!) as {
      phienBan: number
      segments: { tocDoVideo: number }[]
    }
    expect(manifest.phienBan).toBe(3)
    expect(manifest.segments.map((s) => s.tocDoVideo)).toEqual([1, 1])
  })

  it('mệnh đề trước tràn qua neo → clip ghép đặt mệnh đề sau +50 ms; thời lượng clip GHÉP (không phải tổng mệnh đề) vào khopThoiLuong', async () => {
    // Clause 0 lasts 1600 ms, past the 1500 ms anchor → clause 1 at 1650. The composed clip is
    // 4425 ms against a 2950 ms budget: r = 1.5 → video 0.8, heSo 1.2.
    const d = depsMenhDe({
      doThoiLuongMs: vi.fn(async (tep: string) => (tep.includes('ghep-') ? 4425 : tep.includes('c0') ? 1600 : 700)),
    })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    const [phan] = (d.ghep as ReturnType<typeof vi.fn>).mock.calls[0] as [{ batDauMs: number }[]]
    expect(phan.map((p) => p.batDauMs)).toEqual([0, 1650])
    const manifest = JSON.parse((r as { markdown: string }).markdown.split('```dubtrack\n')[1]!.split('\n```')[0]!) as {
      segments: { heSo: number; tocDoVideo: number }[]
    }
    expect(manifest.segments).toEqual([expect.objectContaining({ heSo: 1.2, tocDoVideo: 0.8 })])
  })

  it('lamSach trả false (clip gần như im lặng) → dùng clip gốc, ghi log, không chặn task', async () => {
    const d = taoDeps({ lamSach: vi.fn(async (vao: string) => !vao.includes('h1')) })
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    const clips = (d.gomFile as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as Clip[]
    expect(clips.map((c) => c.tep)).toEqual(['/cache/v/tts/h0-s3.m4a', '/cache/v/tts/h1.m4a'])
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('giữ clip gốc'))
  })

  it('clip đã làm sạch có sẵn → không chạy lamSach lần nữa', async () => {
    const d = taoDeps({ coTep: vi.fn(async (p: string) => p.endsWith('-s3.m4a')) })
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(d.lamSach).not.toHaveBeenCalled()
    expect(d.doThoiLuongMs).toHaveBeenCalledWith('/cache/v/tts/h0-s3.m4a')
  })

  it('ffmpeg làm sạch hỏng → task lỗi theo đường ffmpeg có sẵn, không gửi clip chưa làm sạch', async () => {
    const d = taoDeps({ lamSach: vi.fn(async () => Promise.reject(new Error('ffmpeg exit 1'))) })
    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).rejects.toThrow('ffmpeg exit 1')
    expect(d.gomFile).not.toHaveBeenCalled()
  })
})

describe('chayLongTieng — từng phần, báo tiến độ', () => {
  // Rows at 0/10/20 s fill the 30 s first chunk, 40/100 s the second, 300 s the third.
  const MOC_GIAY = [0, 10, 20, 40, 100, 300]
  function mmss(s: number): string {
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.0`
  }
  function markdownSauDong(): string {
    return [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      ...MOC_GIAY.map((s, k) => `| ${mmss(s)}–${mmss(s + 1)} | Row ${k} | Dòng ${k} |`),
    ].join('\n')
  }
  // Row 2 overruns its slot, so its push reaches into chunk 2: the fit must carry across the cut.
  const AM_MS = (k: number): number => (k === 2 ? 40_000 : 500)
  const chiSo = (tep: string): number => Number(/\/c(\d+)/.exec(tep)?.[1])

  function depsChunk(over: Partial<ChayLongTiengDeps> = {}): { d: ChayLongTiengDeps; thuTu: string[] } {
    const thuTu: string[] = []
    const d = taoDeps({
      khach: taoFakeKhach({
        docTrang: vi.fn(async () => ({ markdown: markdownSauDong() })),
        tienDo: vi.fn(async () => {
          thuTu.push('tienDo')
          return 'ok' as const
        }),
      }),
      sinhTts: vi.fn(async (doan: readonly Doan[]) => {
        thuTu.push(`tts:${doan.map((x) => x.i).join(',')}`)
        return doan.filter((x) => x.goc !== '' || x.viet !== '').map((x) => ({ i: x.i, tep: `/cache/v/tts/c${x.i}.m4a` }))
      }),
      doThoiLuongMs: vi.fn(async (tep: string) => (tep.includes('-x') ? 21_000 : AM_MS(chiSo(tep)))),
      gomFile: vi.fn(async (clips: readonly Clip[]) => {
        let offset = 0
        return {
          files: [{ tep: '/tmp/sprite-0.m4a', ms: clips.reduce((t, c) => t + c.durMs, 0) }],
          segments: clips.map((c) => {
            const s = { i: c.i, file: 0, offset, dur: c.durMs, playStart: c.playStart, playDur: c.playDur, batDauMs: c.batDauMs, heSo: c.heSo, tocDoVideo: c.tocDoVideo }
            offset += c.durMs
            return s
          }),
        }
      }),
      ...over,
    })
    return { d, thuTu }
  }
  function manifestTrongMarkdown(r: unknown): { files: { id: string }[]; segments: SegmentRa[]; taoLuc: string } {
    const md = (r as { markdown: string }).markdown
    return JSON.parse(/```dubtrack\n(.*)\n```/.exec(md)?.[1] as string)
  }
  type GoiTienDo = [string, { taoLuc: string; files: unknown[]; segments: unknown[] }][]

  it('3 đoạn → tienDo 3 lần, mỗi manifest là tiền tố của manifest sau, cùng taoLuc; markdown trả về = manifest thứ 3', async () => {
    // An advancing clock: only reading `now` once per task keeps every post on the same taoLuc.
    let tick = 0
    const now = vi.fn(() => new Date(Date.parse(TAO_LUC) + 1000 * tick++))
    const { d } = depsChunk({ now })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(now).toHaveBeenCalledTimes(1)

    const goi = (d.khach.tienDo as ReturnType<typeof vi.fn>).mock.calls as GoiTienDo
    for (const g of goi) expect(g[1].taoLuc).toBe(TAO_LUC)
    expect(manifestTrongMarkdown(r).taoLuc).toBe(TAO_LUC)
    expect(goi).toHaveLength(3)
    expect(goi.map((g) => g[0])).toEqual(['t1', 't1', 't1'])
    expect(goi.map((g) => g[1].segments.length)).toEqual([3, 5, 6])
    expect(goi.map((g) => g[1].files.length)).toEqual([1, 2, 3])
    for (let k = 1; k < 3; k++) {
      const truoc = (goi[k - 1] as GoiTienDo[number])[1]
      const sau = (goi[k] as GoiTienDo[number])[1]
      expect(sau.files.slice(0, truoc.files.length)).toEqual(truoc.files)
      expect(sau.segments.slice(0, truoc.segments.length)).toEqual(truoc.segments)
      expect(sau.taoLuc).toBe(TAO_LUC)
    }
    expect(manifestTrongMarkdown(r)).toEqual((goi[2] as GoiTienDo[number])[1])
  })

  it('tên tệp tải lên đếm cộng dồn; segment.file trỏ đúng tệp trong manifest', async () => {
    const { d } = depsChunk()
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect((d.khach.taiFile as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual([`${VIDEO_ID}-1.m4a`, `${VIDEO_ID}-2.m4a`, `${VIDEO_ID}-3.m4a`])
    const m = manifestTrongMarkdown(r)
    expect(m.segments.map((s) => s.file)).toEqual([0, 0, 0, 1, 1, 2])
    expect(m.files.map((f) => f.id)).toEqual([1, 2, 3].map((n) => `id-${VIDEO_ID}-${n}.m4a`))
  })

  it('playStart/playDur/heSo/tocDoVideo bằng kết quả khopThoiLuong một lượt trên cả bảng (đẩy vượt ranh giới đoạn)', async () => {
    const { d } = depsChunk()
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    const mot = khopThoiLuong(MOC_GIAY.map((s, k) => ({ i: k, batDauMs: s * 1000, ketThucMs: (s + 1) * 1000, amMs: AM_MS(k) })))
    const m = manifestTrongMarkdown(r)
    expect(m.segments.map((s) => ({ i: s.i, heSo: s.heSo, tocDoVideo: s.tocDoVideo, playStart: s.playStart, playDur: s.playDur }))).toEqual(mot)
    // The fixture only proves continuation if row 2's overrun really pushes row 3 past its own start.
    expect((mot[3] as { playStart: number }).playStart).toBeGreaterThan(40_000)
  })

  it('tienDo đầu tiên chạy trước yêu cầu TTS của đoạn 2', async () => {
    const { d, thuTu } = depsChunk()
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(thuTu).toEqual(['tts:0,1,2', 'tienDo', 'tts:3,4', 'tienDo', 'tts:5', 'tienDo'])
  })

  it("tienDo trả 'bo_qua' ở mọi đoạn → task vẫn trả markdown đủ, đúng một dòng log kèm trạng thái", async () => {
    const tienDo = vi.fn(async (_id: string, _m: unknown, baoLy?: (ly: string) => void) => {
      baoLy?.('502 bad_gateway')
      return 'bo_qua' as const
    })
    const { d } = depsChunk({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: markdownSauDong() })), tienDo }) })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(tienDo).toHaveBeenCalledTimes(3)
    expect(manifestTrongMarkdown(r).segments).toHaveLength(6)
    const dong = (d.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string).filter((s) => s.startsWith('tiến độ:'))
    expect(dong).toEqual(['tiến độ: server không nhận (502 bad_gateway) — tiếp tục'])
  })

  it("tienDo trả 'tu_choi' ở đoạn 1 → không gửi tiến độ nữa, vẫn lồng tiếng tới hết, một dòng log ngừng", async () => {
    const tienDo = vi.fn(async (_id: string, _m: unknown, baoLy?: (ly: string) => void) => {
      baoLy?.('409 khong_dang_chay')
      return 'tu_choi' as const
    })
    const { d, thuTu } = depsChunk({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: markdownSauDong() })), tienDo }) })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(tienDo).toHaveBeenCalledTimes(1)
    expect(thuTu.filter((x) => x.startsWith('tts:'))).toEqual(['tts:0,1,2', 'tts:3,4', 'tts:5'])
    expect(manifestTrongMarkdown(r).segments).toHaveLength(6)
    const log = (d.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)
    expect(log.filter((s) => s.startsWith('tiến độ:'))).toEqual(['tiến độ: server từ chối (409 khong_dang_chay) — ngừng gửi tiến độ, vẫn lồng tiếng tới hết'])
    expect(log.filter((s) => s.startsWith('đoạn ')).map((s) => /(ok|bỏ qua|từ chối|ngừng)$/.exec(s)?.[1])).toEqual(['từ chối', 'ngừng', 'ngừng'])
  })

  it("tienDo 'bo_qua' rồi 'tu_choi' ở đoạn 2 → đoạn 3 không gửi", async () => {
    const kq = ['bo_qua', 'tu_choi'] as const
    let lan = 0
    const tienDo = vi.fn(async (_id: string, _m: unknown, baoLy: (ly: string) => void) => {
      baoLy(lan === 0 ? '502 bad_gateway' : '413 payload_too_large')
      return kq[lan++] as (typeof kq)[number]
    })
    const { d } = depsChunk({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: markdownSauDong() })), tienDo }) })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(tienDo).toHaveBeenCalledTimes(2)
    expect(manifestTrongMarkdown(r).segments).toHaveLength(6)
  })

  it('lý do bo_qua đổi giữa các đoạn → log lại, mỗi lý do khác nhau một dòng', async () => {
    const lyDo = ['502 bad_gateway', '502 bad_gateway', 'Error: ECONNRESET']
    let lan = 0
    const tienDo = vi.fn(async (_id: string, _m: unknown, baoLy?: (ly: string) => void) => {
      baoLy?.(lyDo[lan++] as string)
      return 'bo_qua' as const
    })
    const { d } = depsChunk({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: markdownSauDong() })), tienDo }) })
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    const dong = (d.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string).filter((s) => s.startsWith('tiến độ:'))
    expect(dong).toEqual(['tiến độ: server không nhận (502 bad_gateway) — tiếp tục', 'tiến độ: server không nhận (Error: ECONNRESET) — tiếp tục'])
  })

  it('mỗi đoạn một dòng log đoạn k/K', async () => {
    const { d } = depsChunk()
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    const dong = (d.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string).filter((s) => s.startsWith('đoạn '))
    expect(dong).toHaveLength(3)
    expect(dong[0]).toMatch(/^đoạn 1\/3: 3 dòng, tts \d+ms, gộp \d+ms, tải \d+ms, tăng tốc 1\/3, 3 byte, tiến độ \d+ms ok$/)
    expect(dong[2]).toMatch(/^đoạn 3\/3: 1 dòng, /)
  })

  it('đoạn toàn dòng trống bị bỏ qua (không tienDo cho nó); fit nối tiếp từ dòng cuối thật sự đã fit', async () => {
    const md = markdownSauDong().replace('| Row 3 | Dòng 3 |', '| |  |').replace('| Row 4 | Dòng 4 |', '| |  |')
    const { d } = depsChunk({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: md })) }),
    })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    expect(d.khach.tienDo).toHaveBeenCalledTimes(2)
    expect(manifestTrongMarkdown(r).segments.map((s) => s.i)).toEqual([0, 1, 2, 5])
  })

  // Tables built from explicit start seconds; `viet` '' makes a row blank when `goc` is '' too.
  function bangTuMoc(dong: { s: number; trong?: boolean; dai?: boolean }[]): string {
    return [
      '```youtube',
      JSON.stringify({ videoId: VIDEO_ID }),
      '```',
      '',
      '| Thời gian | Gốc | Tiếng Việt |',
      '| --- | --- | --- |',
      ...dong.map((x, k) => {
        const het = x.dai === true ? x.s + 3 : x.s + 1
        if (x.trong === true) return `| ${mmss(x.s)}–${mmss(het)} | | |`
        return x.dai === true ? `| ${mmss(x.s)}–${mmss(het)} | Hello there, my friends | Xin chào, các bạn. |` : `| ${mmss(x.s)}–${mmss(het)} | Row ${k} | Dòng ${k} |`
      }),
    ].join('\n')
  }
  const lamTheoAm = (am: (k: number) => number): ((tep: string) => Promise<number>) => async (tep) => (tep.includes('-x') ? 21_000 : am(chiSo(tep)))

  it('có mệnh đề: mỗi đoạn nhận đúng dải i của các mệnh đề thuộc dòng của nó; segment một dòng một cái', async () => {
    const mocs = [0, 10, 20, 40, 100]
    const tu = mocs.flatMap((s) => [
      { text: 'hello there', startMs: s * 1000, endMs: s * 1000 + 300 },
      { text: 'my friends', startMs: s * 1000 + 1500, endMs: s * 1000 + 2000 },
    ])
    const { d, thuTu } = depsChunk({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: bangTuMoc(mocs.map((s) => ({ s, dai: true }))) })) }),
      layTu: vi.fn(async () => tu),
      doThoiLuongMs: vi.fn(async (tep: string) => (tep.includes('ghep-') ? 2200 : 700)),
    })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    // Two clauses per row: row k owns positions 2k and 2k+1, so a chunk's slice is not [row index…].
    expect(thuTu.filter((x) => x.startsWith('tts:'))).toEqual(['tts:0,1,2,3,4,5', 'tts:6,7,8,9'])
    const mot = khopThoiLuong(mocs.map((s, k) => ({ i: k, batDauMs: s * 1000, ketThucMs: (s + 3) * 1000, amMs: 2200 })))
    expect(manifestTrongMarkdown(r).segments.map((s) => ({ i: s.i, heSo: s.heSo, playStart: s.playStart, playDur: s.playDur }))).toEqual(
      mot.map((x) => ({ i: x.i, heSo: x.heSo, playStart: x.playStart, playDur: x.playDur })),
    )
  })

  it('đoạn trống ở giữa: fit nối từ dòng cuối đã fit, qua đoạn trống, tới dòng có tiếng kế tiếp (đúng bằng khopThoiLuong một lượt)', async () => {
    // Row 2 overruns by a lot; the blank chunk [40 s] must neither reset the carry nor stand in as `sau`.
    const am = (k: number): number => (k === 2 ? 500_000 : 500)
    const { d } = depsChunk({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: bangTuMoc([{ s: 0 }, { s: 10 }, { s: 20 }, { s: 40, trong: true }, { s: 230 }]) })) }),
      doThoiLuongMs: vi.fn(lamTheoAm(am)),
    })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect(d.khach.tienDo).toHaveBeenCalledTimes(2)
    const mot = khopThoiLuong([0, 10, 20, 230].map((s, j) => ({ i: j === 3 ? 4 : j, batDauMs: s * 1000, ketThucMs: (s + 1) * 1000, amMs: am(j === 3 ? 4 : j) })))
    expect((mot[3] as { playStart: number }).playStart).toBeGreaterThan(230_000)
    expect(manifestTrongMarkdown(r).segments.map((s) => ({ i: s.i, heSo: s.heSo, playStart: s.playStart, playDur: s.playDur }))).toEqual(
      mot.map((x) => ({ i: x.i, heSo: x.heSo, playStart: x.playStart, playDur: x.playDur })),
    )
  })

  it('dòng đầu đoạn kế tiếp trống: ngân sách dòng cuối đoạn tính tới dòng CÓ TIẾNG sau đó, không phải dòng trống', async () => {
    const am = (k: number): number => (k === 2 ? 100_000 : 500)
    const { d } = depsChunk({
      khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: bangTuMoc([{ s: 0 }, { s: 10 }, { s: 20 }, { s: 40, trong: true }, { s: 100 }]) })) }),
      doThoiLuongMs: vi.fn(lamTheoAm(am)),
    })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    const mot = khopThoiLuong([0, 10, 20, 100].map((s, j) => ({ i: j === 3 ? 4 : j, batDauMs: s * 1000, ketThucMs: (s + 1) * 1000, amMs: am(j === 3 ? 4 : j) })))
    expect(manifestTrongMarkdown(r).segments.map((s) => ({ i: s.i, heSo: s.heSo, playStart: s.playStart, playDur: s.playDur }))).toEqual(
      mot.map((x) => ({ i: x.i, heSo: x.heSo, playStart: x.playStart, playDur: x.playDur })),
    )
  })

  it('một đoạn gomFile ra 2 tệp: tên tải lên -1..-4, segment.file dịch đúng, không sprite nào trộn hai đoạn', async () => {
    let lan = 0
    const clipTheoLanGom: number[][] = []
    const { d } = depsChunk({
      gomFile: vi.fn(async (clips: readonly Clip[]) => {
        const c = lan++
        clipTheoLanGom.push(clips.map((x) => x.i))
        const hai = clips.length === 2
        const seg = (x: Clip, f: number) => ({ i: x.i, file: f, offset: 0, dur: x.durMs, playStart: x.playStart, playDur: x.playDur, batDauMs: x.batDauMs, heSo: x.heSo, tocDoVideo: x.tocDoVideo })
        return {
          files: hai ? [{ tep: `/tmp/g${c}-0.m4a`, ms: 1 }, { tep: `/tmp/g${c}-1.m4a`, ms: 1 }] : [{ tep: `/tmp/g${c}-0.m4a`, ms: 1 }],
          segments: clips.map((x, j) => seg(x, hai ? j : 0)),
        }
      }),
    })
    const r = await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)

    expect((d.khach.taiFile as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual([1, 2, 3, 4].map((n) => `${VIDEO_ID}-${n}.m4a`))
    expect((d.docTep as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual(['/tmp/g0-0.m4a', '/tmp/g1-0.m4a', '/tmp/g1-1.m4a', '/tmp/g2-0.m4a'])
    expect(clipTheoLanGom).toEqual([[0, 1, 2], [3, 4], [5]])
    expect(manifestTrongMarkdown(r).segments.map((s) => s.file)).toEqual([0, 0, 0, 1, 2, 3])
  })

  it('sinhTts trả i ngoài dải của đoạn (dù hợp lệ với cả bảng) → ném lỗi không khớp', async () => {
    const { d } = depsChunk({ sinhTts: vi.fn(async () => [{ i: 0, tep: '/cache/v/tts/c0.m4a' }, { i: 3, tep: '/cache/v/tts/c3.m4a' }]) })
    await expect(chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)).rejects.toThrow(/không khớp bảng phụ đề/)
  })

  it("log đoạn ghi kết quả tiến độ; 502, ok, 502 → lý do được log hai lần (ok làm mới)", async () => {
    const kq = ['bo_qua', 'ok', 'bo_qua'] as const
    let lan = 0
    const tienDo = vi.fn(async (_id: string, _m: unknown, baoLy: (ly: string) => void) => {
      const x = kq[lan++] as (typeof kq)[number]
      if (x === 'bo_qua') baoLy('502 bad_gateway')
      return x
    })
    const { d } = depsChunk({ khach: taoFakeKhach({ docTrang: vi.fn(async () => ({ markdown: markdownSauDong() })), tienDo }) })
    await chayLongTieng(taoTask({ videoId: VIDEO_ID, giong: 'alloy' }), d)
    const log = (d.log as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as string)
    expect(log.filter((s) => s.startsWith('tiến độ:'))).toHaveLength(2)
    expect(log.filter((s) => s.startsWith('đoạn ')).map((s) => /(ok|bỏ qua)$/.exec(s)?.[1])).toEqual(['bỏ qua', 'ok', 'bỏ qua'])
  })
})
