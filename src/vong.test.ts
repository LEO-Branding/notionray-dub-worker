import { describe, expect, it, vi } from 'vitest'
import { LoiDich } from './dich/openai.js'
import { LoiKhach, type AgentTask, type Khach } from './khach.js'
import { LoiGom } from './longTieng/gomFile.js'
import { LoiTts } from './longTieng/tts.js'
import { chayMai, motVong } from './vong.js'

function taoTask(over: Partial<AgentTask> = {}): AgentTask {
  return {
    id: 't1',
    loai: 'phu_de',
    pageId: 'p1',
    prompt: '',
    duLieu: null,
    trangThai: 'cho',
    loi: null,
    createdAt: '2026-09-19T00:00:00.000Z',
    ...over,
  }
}

function taoFakeKhach(over: Partial<Khach> = {}): Khach {
  return {
    layTasksCho: vi.fn(async () => []),
    nhan: vi.fn(async () => 'ok' as const),
    xong: vi.fn(async () => 'ok' as const),
    loi: vi.fn(async () => undefined),
    docTrang: vi.fn(),
    taiFile: vi.fn(),
    dayGiongLocal: vi.fn(),
    tienDo: vi.fn(async () => 'ok' as const),
    ...over,
  }
}

function taoLog(): { log: (s: string) => void; dong: string[] } {
  const dong: string[] = []
  return { log: (s: string) => dong.push(s), dong }
}

describe('motVong', () => {
  it('task loai viet_bai không thuộc loaiHieu → bỏ qua, trả ranh', async () => {
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [taoTask({ loai: 'viet_bai' })]) })
    const chay = vi.fn()
    const { log } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('ranh')
    expect(khach.nhan).not.toHaveBeenCalled()
    expect(chay).not.toHaveBeenCalled()
  })

  it('không có task nào chờ → ranh', async () => {
    const khach = taoFakeKhach()
    const chay = vi.fn()
    const { log } = taoLog()
    expect(await motVong({ khach, chay, log })).toBe('ranh')
  })

  it('happy path: nhận, chạy, xong → da_lam', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const chay = vi.fn(async () => ({ markdown: '# xong' }))
    const { log } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.nhan).toHaveBeenCalledWith('t1')
    expect(chay).toHaveBeenCalledWith(task)
    expect(khach.xong).toHaveBeenCalledWith('t1', '# xong')
    expect(khach.loi).not.toHaveBeenCalled()
  })

  it('chay ném lỗi thường (không phải lớp lỗi của worker) → /loi nhận câu cố định, message + stack chỉ vào log', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const chay = vi.fn(async () => {
      throw new Error('ffprobe: không đọc được thời lượng của C:\\Users\\me\\cache\\abc.m4a')
    })
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.loi).toHaveBeenCalledWith('t1', 'Worker lỗi nội bộ — xem log worker')
    expect(khach.xong).not.toHaveBeenCalled()
    expect(dong).toContain('task t1 lỗi: Worker lỗi nội bộ — xem log worker')
    const dongNoiBo = dong.find((d) => d.includes('C:\\Users\\me\\cache\\abc.m4a'))
    expect(dongNoiBo).toBeDefined()
    expect(dongNoiBo).toMatch(/\n\s+at /)
  })

  it('chay ném lỗi không phải Error (string) → cũng là câu cố định', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const chay = vi.fn(async () => {
      throw 'chuỗi thô /var/lib/dub-worker'
    })
    const { log, dong } = taoLog()
    await motVong({ khach, chay, log })
    expect(khach.loi).toHaveBeenCalledWith('t1', 'Worker lỗi nội bộ — xem log worker')
    expect(dong.some((d) => d.includes('chuỗi thô /var/lib/dub-worker'))).toBe(true)
  })

  it('chay ném LoiKhach/LoiDich/LoiTts/LoiGom → message của lớp đó đi thẳng ra /loi với tiền tố "Worker lỗi: "', async () => {
    const cacLoi = [
      new LoiKhach('NotionRay trả về 500', 500, null),
      new LoiDich('OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY'),
      new LoiTts('Không ghi được tệp âm — xem log worker'),
      new LoiGom('Một đoạn âm vượt trần 9437184 byte — video quá dài để tách'),
    ]
    for (const loi of cacLoi) {
      const task = taoTask()
      const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
      const chay = vi.fn(async () => {
        throw loi
      })
      const { log } = taoLog()
      await motVong({ khach, chay, log })
      expect(khach.loi).toHaveBeenCalledWith('t1', `Worker lỗi: ${loi.message}`)
    }
  })

  it('chay ném lỗi lớp của worker có message dài → cắt còn 200 ký tự', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const chay = vi.fn(async () => {
      throw new LoiKhach('x'.repeat(500), null, null)
    })
    const { log } = taoLog()
    await motVong({ khach, chay, log })
    const thongBao = (khach.loi as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as string
    expect(thongBao).toBe(`Worker lỗi: ${'x'.repeat(200)}`)
  })

  it('khach.nhan ném → không gọi chay, log có message lẫn cause, trả bo_qua (phải ngủ, tránh vòng lặp nóng khi 4xx)', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      nhan: vi.fn(async () => {
        throw new LoiKhach('Không gọi được NotionRay', null, null, { cause: new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:8787') }) })
      }),
    })
    const chay = vi.fn()
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('bo_qua')
    expect(chay).not.toHaveBeenCalled()
    expect(khach.loi).not.toHaveBeenCalled()
    const dongLoi = dong.find((d) => d.includes('nhận task t1 lỗi'))
    expect(dongLoi).toContain('Không gọi được NotionRay')
    expect(dongLoi).toContain('fetch failed')
    expect(dongLoi).toContain('ECONNREFUSED')
  })

  it('khach.loi ném → không thoát motVong, log "báo lỗi task … thất bại", trả da_lam', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      loi: vi.fn(async () => {
        throw new LoiKhach('NotionRay trả về 500', 500, null)
      }),
    })
    const chay = vi.fn(async () => ({ thongBao: 'Video không có phụ đề' }))
    const { log, dong } = taoLog()
    await expect(motVong({ khach, chay, log })).resolves.toBe('da_lam')
    expect(dong.some((d) => d.includes('báo lỗi task t1 thất bại') && d.includes('500'))).toBe(true)
  })

  it('chay ném lỗi kiểu execa (có shortMessage) → /loi nhận câu cố định, log giữ shortMessage + đuôi stderr', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const loiExeca = Object.assign(new Error('Command failed with exit code 1: ffmpeg -y -i a.m4a\n\nstderr...'), {
      shortMessage: 'Command failed with exit code 1: ffmpeg -y -i a.m4a',
      stderr: 'line1\nline2\nline3\nline4\nline5\nline6\nline7',
    })
    const chay = vi.fn(async () => {
      throw loiExeca
    })
    const { log, dong } = taoLog()
    await motVong({ khach, chay, log })
    expect(khach.loi).toHaveBeenCalledWith('t1', 'Worker lỗi: ffmpeg/ffprobe/yt-dlp lỗi — xem log worker')
    const dongLoi = dong.find((d) => d.includes('Command failed with exit code 1: ffmpeg -y -i a.m4a'))
    expect(dongLoi).toBeDefined()
    expect(dongLoi).toContain('line7')
    expect(dongLoi).not.toContain('line1')
  })

  it('nhan trả da_nhan (409) → bỏ qua, không gọi chay', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      nhan: vi.fn(async () => 'da_nhan' as const),
    })
    const chay = vi.fn()
    const { log } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('bo_qua')
    expect(chay).not.toHaveBeenCalled()
  })

  it('xong trả sai_trang_thai (409) → coi là xong, không gọi loi', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      xong: vi.fn(async () => 'sai_trang_thai' as const),
    })
    const chay = vi.fn(async () => ({ markdown: '# xong' }))
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.loi).not.toHaveBeenCalled()
    expect(dong.some((d) => d.includes('đã xong trước đó'))).toBe(true)
  })

  it('xong trả trang_da_xoa → log và bỏ, không gọi loi', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      xong: vi.fn(async () => 'trang_da_xoa' as const),
    })
    const chay = vi.fn(async () => ({ markdown: '# xong' }))
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.loi).not.toHaveBeenCalled()
    expect(dong.length).toBeGreaterThan(0)
  })

  it('chay trả { thongBao } → loi được gọi với thongBao, và dòng log "task <id> lỗi:" trước đó', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const chay = vi.fn(async () => ({ thongBao: 'Video không có phụ đề' }))
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.loi).toHaveBeenCalledWith('t1', 'Video không có phụ đề')
    expect(khach.xong).not.toHaveBeenCalled()
    expect(dong).toContain('task t1 lỗi: Video không có phụ đề')
  })

  it('khach.xong ném LoiKhach 5xx (hết retry) → nuốt lỗi, log, không gọi loi, trả da_lam', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      xong: vi.fn(async () => {
        throw new LoiKhach('NotionRay trả về 500', 500, null)
      }),
    })
    const chay = vi.fn(async () => ({ markdown: '# xong' }))
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.loi).not.toHaveBeenCalled()
    expect(dong.length).toBeGreaterThan(0)
  })

  it('khach.xong ném LoiKhach 4xx (413) → báo /loi để task không kẹt dang_chay, trả da_lam', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      xong: vi.fn(async () => {
        throw new LoiKhach('NotionRay trả về 413', 413, 'payload_too_large')
      }),
    })
    const chay = vi.fn(async () => ({ markdown: '# xong' }))
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('da_lam')
    expect(khach.loi).toHaveBeenCalledWith('t1', 'Không ghi được kết quả — NotionRay trả về 413 payload_too_large')
    expect(dong.some((d) => d.includes('413'))).toBe(true)
  })

  it('khach.xong ném LoiKhach 4xx không có ma → thông báo không có khoảng trắng thừa', async () => {
    const task = taoTask()
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => [task]),
      xong: vi.fn(async () => {
        throw new LoiKhach('NotionRay trả về 400', 400, null)
      }),
    })
    const chay = vi.fn(async () => ({ markdown: '# xong' }))
    const { log } = taoLog()
    await motVong({ khach, chay, log })
    expect(khach.loi).toHaveBeenCalledWith('t1', 'Không ghi được kết quả — NotionRay trả về 400')
  })

  it('layTasksCho ném LoiKhach → nuốt lỗi, log, trả ranh', async () => {
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => {
        throw new LoiKhach('Không gọi được NotionRay', null, null)
      }),
    })
    const chay = vi.fn()
    const { log, dong } = taoLog()
    const ketQua = await motVong({ khach, chay, log })
    expect(ketQua).toBe('ranh')
    expect(dong.length).toBeGreaterThan(0)
  })

  it('loaiHieu tuỳ chỉnh giới hạn task được nhận', async () => {
    const task = taoTask({ loai: 'long_tieng' })
    const khach = taoFakeKhach({ layTasksCho: vi.fn(async () => [task]) })
    const chay = vi.fn(async () => ({ markdown: 'x' }))
    const { log } = taoLog()
    const ketQua = await motVong({ khach, chay, log, loaiHieu: new Set(['phu_de']) })
    expect(ketQua).toBe('ranh')
    expect(chay).not.toHaveBeenCalled()
  })
})

describe('chayMai', () => {
  it('lặp tới khi dungKhi true; sau ranh thì ngủ pollMs', async () => {
    const khach = taoFakeKhach()
    const chay = vi.fn()
    const { log } = taoLog()
    const nguDe = vi.fn(async () => undefined)
    let soLan = 0
    const dungKhi = vi.fn(() => {
      soLan++
      return soLan > 1
    })
    await chayMai({ khach, chay, log, pollMs: 1234, nguDe, dungKhi })
    expect(nguDe).toHaveBeenCalledWith(1234)
    expect(nguDe).toHaveBeenCalledTimes(1)
  })

  it('da_lam thì lặp tiếp ngay, không ngủ', async () => {
    const task = taoTask()
    let laLanDau = true
    const khach = taoFakeKhach({
      layTasksCho: vi.fn(async () => (laLanDau ? [task] : [])),
    })
    const chay = vi.fn(async () => {
      laLanDau = false
      return { markdown: 'x' }
    })
    const { log } = taoLog()
    const nguDe = vi.fn(async () => undefined)
    let soLan = 0
    const dungKhi = vi.fn(() => {
      soLan++
      return soLan > 2
    })
    await chayMai({ khach, chay, log, pollMs: 1000, nguDe, dungKhi })
    // Round 1: da_lam (no sleep) → round 2: ranh (one sleep) → stop.
    expect(nguDe).toHaveBeenCalledTimes(1)
  })

  it('motVong ném lỗi ngoài dự kiến vẫn log và ngủ pollMs, không sập vòng lặp', async () => {
    const khach: Khach = {
      layTasksCho: vi.fn(async () => {
        throw new Error('sập')
      }),
      nhan: vi.fn(),
      xong: vi.fn(),
      loi: vi.fn(),
      docTrang: vi.fn(),
      taiFile: vi.fn(),
      dayGiongLocal: vi.fn(),
      tienDo: vi.fn(),
    }
    const chay = vi.fn()
    const { log } = taoLog()
    const nguDe = vi.fn(async () => undefined)
    let soLan = 0
    const dungKhi = vi.fn(() => {
      soLan++
      return soLan > 1
    })
    await chayMai({ khach, chay, log, pollMs: 500, nguDe, dungKhi })
    expect(nguDe).toHaveBeenCalledWith(500)
  })
})
