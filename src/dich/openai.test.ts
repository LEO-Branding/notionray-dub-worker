import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import { describe, expect, it, vi } from 'vitest'
import { LoiDich, LoiDichSaiDinhDang, dichBatch, dichTatCa, laLoiTamThoi, phanTich, taoKhachChatOpenai, type KhachChat } from './openai.js'

function khachGia(taoJson: KhachChat['taoJson'], ten = 'OpenAI', bienKhoa = 'OPENAI_API_KEY'): KhachChat {
  return { ten, bienKhoa, taoJson }
}

// Shorthand for the wire shape: `{"dich":[{"i":0,"vi":"…"},…]}` from a plain list of translations.
function traLoi(vi: string[]): string {
  return JSON.stringify({ dich: vi.map((v, i) => ({ i, vi: v })) })
}

// A fake that translates whatever indexed lines it is given — for batch/ordering tests.
function khachDichTheoLo(bien: (en: string) => string = (c) => `[${c}]`): KhachChat {
  return khachGia(
    vi.fn().mockImplementation((system: string, user: string) => {
      const { cau } = JSON.parse(user) as { cau: { i: number; en: string }[] }
      return Promise.resolve(JSON.stringify({ dich: cau.map((c) => ({ i: c.i, vi: bien(c.en) })) }))
    }),
  )
}

describe('taoKhachChatOpenai', () => {
  // Construction only — actually calling taoJson would hit the real OpenAI API; all
  // retry/parsing logic above is exercised against the fake KhachChat instead.
  it('khởi tạo được, trả về đối tượng có taoJson', () => {
    const k = taoKhachChatOpenai('sk-fake', 'gpt-4.1-mini')
    expect(typeof k.taoJson).toBe('function')
  })
})

describe('phanTich', () => {
  it('đủ mục, đúng i → mảng theo thứ tự i (không theo thứ tự mảng), trim từng dòng', () => {
    const r = phanTich(JSON.stringify({ dich: [{ i: 1, vi: ' hai ' }, { i: 0, vi: 'một' }] }), 2)
    expect(r).toEqual({ dich: ['một', 'hai'] })
  })

  // The failure seen on a real auto-caption video (u1dW4z5Ye90): 63 items for 50 lines because
  // the model split multi-sentence lines. Same `i` repeated → re-joined, no second call needed.
  it('model tách một dòng thành nhiều mục cùng i → gộp lại bằng khoảng trắng, không phải lỗi', () => {
    const r = phanTich(
      JSON.stringify({ dich: [{ i: 0, vi: 'Câu một.' }, { i: 0, vi: 'Câu hai.' }, { i: 1, vi: 'Ba.' }, { i: 1, vi: ' Bốn. ' }, { i: 1, vi: 'Năm.' }] }),
      2,
    )
    expect(r).toEqual({ dich: ['Câu một. Câu hai.', 'Ba. Bốn. Năm.'] })
  })

  it('thiếu i → lyDo nêu các i thiếu và tổng mục nhận', () => {
    const r = phanTich(JSON.stringify({ dich: [{ i: 0, vi: 'a' }, { i: 2, vi: 'c' }] }), 3)
    expect(r).toEqual({ lyDo: 'nhận 2 mục, thiếu i=1 (cần 3)' })
  })

  it('i ngoài phạm vi → lyDo', () => {
    expect(phanTich(JSON.stringify({ dich: [{ i: 5, vi: 'x' }] }), 1)).toEqual({ lyDo: 'i=5 ngoài 0..0' })
    expect(phanTich(JSON.stringify({ dich: [{ i: -1, vi: 'x' }] }), 1)).toEqual({ lyDo: 'i=-1 ngoài 0..0' })
  })

  it('không phải JSON / không phải object / thiếu dich / mục sai kiểu (kể cả string[] cũ) → lyDo, không ném', () => {
    expect(phanTich('không phải JSON', 1)).toMatchObject({ lyDo: expect.stringContaining('không phải JSON') })
    expect(phanTich('"chuỗi"', 1)).toMatchObject({ lyDo: expect.stringContaining('không phải object') })
    expect(phanTich('{}', 1)).toMatchObject({ lyDo: expect.stringContaining('thiếu mảng dich') })
    expect(phanTich(JSON.stringify({ dich: ['một'] }), 1)).toMatchObject({ lyDo: expect.stringContaining('không phải {i, vi}') })
    expect(phanTich(JSON.stringify({ dich: [{ i: 0.5, vi: 'x' }] }), 1)).toMatchObject({ lyDo: expect.stringContaining('không phải {i, vi}') })
  })
})

describe('dichBatch', () => {
  it('dịch đúng, gọi taoJson với system tiếng Anh + user {n, cau:[{i,en}]} + schema có chỉ số', async () => {
    const taoJson = vi.fn().mockResolvedValue(traLoi(['xin chào', 'tạm biệt']))
    const k = khachGia(taoJson)
    await expect(dichBatch(['hello', 'bye'], k)).resolves.toEqual(['xin chào', 'tạm biệt'])
    expect(taoJson).toHaveBeenCalledTimes(1)
    const [system, user, schema] = taoJson.mock.calls[0] as [string, string, object]
    expect(system).toMatch(/^You translate English subtitle lines/)
    expect(system).not.toMatch(/[àáảãạ]/i) // English-only instructions, no Vietnamese leaking in
    expect(JSON.parse(user)).toEqual({ n: 2, cau: [{ i: 0, en: 'hello' }, { i: 1, en: 'bye' }] })
    expect(schema).toEqual({
      type: 'object',
      properties: {
        dich: {
          type: 'array',
          items: {
            type: 'object',
            properties: { i: { type: 'integer' }, vi: { type: 'string' } },
            required: ['i', 'vi'],
            additionalProperties: false,
          },
        },
      },
      required: ['dich'],
      additionalProperties: false,
    })
  })

  it('cắt khoảng trắng từng dòng dịch, chuỗi rỗng vẫn được chấp nhận', async () => {
    const k = khachGia(vi.fn().mockResolvedValue(traLoi(['  xin chào  ', ''])))
    await expect(dichBatch(['hello', 'bye'], k)).resolves.toEqual(['xin chào', ''])
  })

  it('mảng rỗng → resolve [] ngay, không gọi taoJson', async () => {
    const taoJson = vi.fn()
    await expect(dichBatch([], khachGia(taoJson))).resolves.toEqual([])
    expect(taoJson).not.toHaveBeenCalled()
  })

  it('quá 100 câu → throw ngay, không gọi taoJson', async () => {
    const taoJson = vi.fn()
    const cau = Array.from({ length: 101 }, (_, i) => `câu ${i}`)
    await expect(dichBatch(cau, khachGia(taoJson))).rejects.toThrow()
    expect(taoJson).not.toHaveBeenCalled()
  })

  it('sai định dạng một lần rồi đúng → 2 lần gọi, nguDe(2000) một lần', async () => {
    const taoJson = vi.fn().mockResolvedValueOnce(traLoi(['chỉ một'])).mockResolvedValueOnce(traLoi(['một', 'hai']))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one', 'two'], khachGia(taoJson), nguDe)).resolves.toEqual(['một', 'hai'])
    expect(taoJson).toHaveBeenCalledTimes(2)
    expect(nguDe.mock.calls).toEqual([[2000]])
  })

  it('sai định dạng 2 lần liên tiếp → LoiDichSaiDinhDang ngay (KHÔNG gửi cùng input lần 3), lý do ở cause', async () => {
    const taoJson = vi.fn().mockResolvedValue(traLoi(['chỉ một']))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one', 'two'], khachGia(taoJson), nguDe)).rejects.toMatchObject({
      constructor: LoiDichSaiDinhDang,
      message: 'OpenAI trả về sai định dạng — xem log worker',
      cause: { message: 'nhận 1 mục, thiếu i=1 (cần 2)' },
    })
    expect(taoJson).toHaveBeenCalledTimes(2)
    expect(nguDe.mock.calls).toEqual([[2000]])
  })

  it('LoiDichSaiDinhDang là LoiDich (vong.ts vẫn coi là lỗi của worker)', async () => {
    const k = khachGia(vi.fn().mockResolvedValue('không phải JSON'))
    await expect(dichBatch(['one'], k, vi.fn())).rejects.toBeInstanceOf(LoiDich)
  })

  it('429 cả 3 lần → "quá tải", lỗi cuối nằm ở cause để log', async () => {
    const loi429 = Object.assign(new Error('Too Many Requests'), { status: 429 })
    const k = khachGia(vi.fn().mockRejectedValue(loi429))
    await expect(dichBatch(['one'], k, vi.fn())).rejects.toMatchObject({
      constructor: LoiDich,
      message: 'OpenAI quá tải sau 3 lần — thử lại sau',
      cause: loi429,
    })
  })

  it('APIConnectionError của SDK (timeout, rớt mạng) là tạm thời: retry rồi thành công', async () => {
    const loiKetNoi = new OpenAI.APIConnectionError({ message: 'Connection error.' })
    const taoJson = vi.fn().mockRejectedValueOnce(loiKetNoi).mockResolvedValueOnce(traLoi(['một']))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one'], khachGia(taoJson), nguDe)).resolves.toEqual(['một'])
    expect(taoJson).toHaveBeenCalledTimes(2)
    expect(nguDe.mock.calls).toEqual([[2000]])
  })

  it('lỗi 429 hai lần rồi thành công → backoff nguDe(2000), nguDe(4000)', async () => {
    const loi429 = Object.assign(new Error('Too Many Requests'), { status: 429 })
    const taoJson = vi.fn().mockRejectedValueOnce(loi429).mockRejectedValueOnce(loi429).mockResolvedValueOnce(traLoi(['một', 'hai']))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one', 'two'], khachGia(taoJson), nguDe)).resolves.toEqual(['một', 'hai'])
    expect(taoJson).toHaveBeenCalledTimes(3)
    expect(nguDe.mock.calls).toEqual([[2000], [4000]])
  })

  it('lỗi 5xx cũng backoff như 429', async () => {
    const loi503 = Object.assign(new Error('Service Unavailable'), { status: 503 })
    const taoJson = vi.fn().mockRejectedValueOnce(loi503).mockResolvedValueOnce(traLoi(['một']))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one'], khachGia(taoJson), nguDe)).resolves.toEqual(['một'])
    expect(nguDe.mock.calls).toEqual([[2000]])
  })

  it('lỗi không phải 429/5xx → throw LoiDich ngay, không retry, message tiếng Việt cố định, lỗi gốc nằm ở cause', async () => {
    const loi400 = Object.assign(new Error('Bad Request: invalid schema'), { status: 400 })
    const taoJson = vi.fn().mockRejectedValueOnce(loi400)
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one'], khachGia(taoJson), nguDe)).rejects.toMatchObject({
      constructor: LoiDich,
      message: 'OpenAI từ chối yêu cầu (400)',
      cause: loi400,
    })
    expect(taoJson).toHaveBeenCalledTimes(1)
    expect(nguDe).not.toHaveBeenCalled()
  })

  it.each([
    [401, 'OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY'],
    [403, 'OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY'],
    [404, 'OpenAI lỗi 404 — xem log worker'],
  ])('status %i → message cố định "%s", không lộ text thượng nguồn', async (status, message) => {
    const loi = Object.assign(new Error('Incorrect API key provided: sk-abc'), { status })
    const k = khachGia(vi.fn().mockRejectedValueOnce(loi))
    await expect(dichBatch(['one'], k, vi.fn())).rejects.toMatchObject({ constructor: LoiDich, message })
  })

  it('lỗi mạng không có status và không phải APIConnectionError → "OpenAI lỗi mạng — xem log worker"', async () => {
    const k = khachGia(vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')))
    await expect(dichBatch(['one'], k, vi.fn())).rejects.toMatchObject({
      constructor: LoiDich,
      message: 'OpenAI lỗi mạng — xem log worker',
    })
  })
  it('thông báo lỗi mang tên dịch vụ và biến khoá của khách đang dùng', async () => {
    const loi503 = Object.assign(new Error('Service Unavailable'), { status: 503 })
    const deepseek = khachGia(vi.fn().mockRejectedValue(loi503), 'DeepSeek', 'DEEPSEEK_API_KEY')
    await expect(dichBatch(['one'], deepseek, vi.fn())).rejects.toMatchObject({ message: 'DeepSeek quá tải sau 3 lần — thử lại sau' })
    const loi401 = Object.assign(new Error('Unauthorized'), { status: 401 })
    const anthropic = khachGia(vi.fn().mockRejectedValue(loi401), 'Anthropic', 'ANTHROPIC_API_KEY')
    await expect(dichBatch(['one'], anthropic, vi.fn())).rejects.toMatchObject({ message: 'Anthropic từ chối khoá API — kiểm tra ANTHROPIC_API_KEY' })
    const saiDinhDang = khachGia(vi.fn().mockResolvedValue('không phải JSON'), 'DeepSeek', 'DEEPSEEK_API_KEY')
    await expect(dichBatch(['one'], saiDinhDang, vi.fn())).rejects.toMatchObject({ message: 'DeepSeek trả về sai định dạng — xem log worker' })
  })

  // The production failure of 2026-10-12..16: OpenAI answered "429 You have no credits remaining"
  // and the worker retried it as overload, then told the user to "try later" — which never helps.
  it.each([
    ['OpenAI 429 insufficient_quota', Object.assign(new Error('429 You have no credits remaining'), { status: 429, code: 'insufficient_quota' }), 'OpenAI'],
    ['DeepSeek 402 Insufficient Balance', Object.assign(new Error('Insufficient Balance'), { status: 402 }), 'DeepSeek'],
    ['Anthropic billing_error', Object.assign(new Error('credit balance is too low'), { status: 400, type: 'billing_error' }), 'Anthropic'],
  ])('%s → "hết credit" ngay, không retry', async (_ten, loi, tenDichVu) => {
    const taoJson = vi.fn().mockRejectedValue(loi)
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichBatch(['one'], khachGia(taoJson, tenDichVu), nguDe)).rejects.toMatchObject({
      constructor: LoiDich,
      message: `${tenDichVu} hết credit — nạp thêm tiền hoặc đổi DICH_PROVIDER rồi chạy lại`,
      cause: loi,
    })
    expect(taoJson).toHaveBeenCalledTimes(1)
    expect(nguDe).not.toHaveBeenCalled()
  })
})

describe('dichTatCa', () => {
  it('mảng rỗng → resolve [] ngay, không gọi taoJson', async () => {
    const taoJson = vi.fn()
    await expect(dichTatCa([], khachGia(taoJson))).resolves.toEqual([])
    expect(taoJson).not.toHaveBeenCalled()
  })

  it('chia lô ≤ kichThuoc, gọi tuần tự, ghép kết quả đúng thứ tự; i trong mỗi lô đếm lại từ 0', async () => {
    const cau = Array.from({ length: 120 }, (_, i) => `câu ${i}`)
    const k = khachDichTheoLo()
    const ketQua = await dichTatCa(cau, k)
    const taoJson = k.taoJson as ReturnType<typeof vi.fn>
    expect(taoJson).toHaveBeenCalledTimes(3) // 50 + 50 + 20
    const lo = taoJson.mock.calls.map(([, user]) => JSON.parse(user as string) as { n: number; cau: { i: number }[] })
    expect(lo.map((l) => l.n)).toEqual([50, 50, 20])
    expect(lo[2]?.cau[0]?.i).toBe(0)
    expect(ketQua).toEqual(cau.map((c) => `[${c}]`))
  })

  it('kichThuoc tuỳ chỉnh chia lô đúng', async () => {
    const cau = Array.from({ length: 25 }, (_, i) => `c${i}`)
    const k = khachDichTheoLo((c) => c)
    const ketQua = await dichTatCa(cau, k, 10)
    expect(k.taoJson).toHaveBeenCalledTimes(3) // 10 + 10 + 5
    expect(ketQua).toEqual(cau)
  })

  it('lô sau chỉ bắt đầu sau khi lô trước xong (tuần tự, không song song)', async () => {
    const thuTu: string[] = []
    const taoJson = vi.fn().mockImplementation(async (system: string, user: string) => {
      const { cau } = JSON.parse(user) as { cau: { i: number; en: string }[] }
      thuTu.push(`bắt đầu:${cau[0]?.en}`)
      await new Promise((r) => setTimeout(r, 0))
      thuTu.push(`xong:${cau[0]?.en}`)
      return JSON.stringify({ dich: cau.map((c) => ({ i: c.i, vi: c.en })) })
    })
    await dichTatCa(['a', 'b', 'c', 'd'], khachGia(taoJson), 1)
    expect(thuTu).toEqual(['bắt đầu:a', 'xong:a', 'bắt đầu:b', 'xong:b', 'bắt đầu:c', 'xong:c', 'bắt đầu:d', 'xong:d'])
  })

  // One line the model always mangles must not sink a 50-line task: the batch is halved down to
  // that line, everything else translates normally, and the log names each split.
  it('một dòng luôn sai định dạng → tách đôi lô đến 1 dòng, các dòng khác vẫn dịch, lỗi cuối là LoiDichSaiDinhDang của dòng đó', async () => {
    const cau = ['a', 'b', 'HONG', 'd']
    const taoJson = vi.fn().mockImplementation((system: string, user: string) => {
      const { cau: lo } = JSON.parse(user) as { cau: { i: number; en: string }[] }
      // Any batch containing HONG loses that item (misalignment); others translate fine.
      return Promise.resolve(JSON.stringify({ dich: lo.filter((c) => c.en !== 'HONG').map((c) => ({ i: c.i, vi: `[${c.en}]` })) }))
    })
    const log = vi.fn()
    const nguDe = vi.fn().mockResolvedValue(undefined)
    await expect(dichTatCa(cau, khachGia(taoJson), 50, nguDe, log)).rejects.toBeInstanceOf(LoiDichSaiDinhDang)
    const lo = taoJson.mock.calls.map(([, user]) => (JSON.parse(user as string) as { cau: { en: string }[] }).cau.map((c) => c.en))
    // 4 (×2) → 2+2: [a,b] ok, [HONG,d] (×2) → 1+1: [HONG] (×2) fails for good
    expect(lo).toEqual([cau, cau, ['a', 'b'], ['HONG', 'd'], ['HONG', 'd'], ['HONG'], ['HONG']])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('lô 4 dòng sai định dạng'))
    expect(log).toHaveBeenCalledWith(expect.stringContaining('tách 1 + 1'))
  })

  it('tách lô khi sai định dạng rồi thành công → kết quả đủ và đúng thứ tự', async () => {
    const cau = ['a', 'b', 'c', 'd', 'e']
    const taoJson = vi.fn().mockImplementation((system: string, user: string) => {
      const { cau: lo } = JSON.parse(user) as { cau: { i: number; en: string }[] }
      // The full batch is misaligned both times; halves are fine.
      if (lo.length === 5) return Promise.resolve(JSON.stringify({ dich: lo.slice(1).map((c) => ({ i: c.i, vi: c.en })) }))
      return Promise.resolve(JSON.stringify({ dich: lo.map((c) => ({ i: c.i, vi: `[${c.en}]` })) }))
    })
    const ketQua = await dichTatCa(cau, khachGia(taoJson), 50, vi.fn().mockResolvedValue(undefined))
    expect(ketQua).toEqual(['[a]', '[b]', '[c]', '[d]', '[e]'])
    expect(taoJson).toHaveBeenCalledTimes(4) // 5, 5, then [a,b,c] and [d,e]
  })

  it('lỗi khác (429 hết retry) không được tách lô — ném thẳng', async () => {
    const loi429 = Object.assign(new Error('Too Many Requests'), { status: 429 })
    const taoJson = vi.fn().mockRejectedValue(loi429)
    await expect(dichTatCa(['a', 'b'], khachGia(taoJson), 50, vi.fn().mockResolvedValue(undefined))).rejects.toMatchObject({
      message: 'OpenAI quá tải sau 3 lần — thử lại sau',
    })
    expect(taoJson).toHaveBeenCalledTimes(3)
  })
})

describe('laLoiTamThoi — lỗi mạng của fetch toàn cục', () => {
  it('APIConnectionError của SDK Anthropic → true', () => {
    expect(laLoiTamThoi(new Anthropic.APIConnectionError({ message: 'Connection error.' }))).toBe(true)
  })

  it('hết credit không bao giờ là tạm thời, kể cả khi mang status 429', () => {
    expect(laLoiTamThoi(Object.assign(new Error('x'), { status: 429, code: 'insufficient_quota' }))).toBe(false)
  })

  it('TypeError "fetch failed" với cause.code mạng → true', () => {
    for (const code of ['ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']) {
      expect(laLoiTamThoi(new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) }))).toBe(true)
    }
  })

  it('AbortSignal.timeout → DOMException TimeoutError → true; AbortError → true', () => {
    expect(laLoiTamThoi(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe(true)
    expect(laLoiTamThoi(new DOMException('aborted', 'AbortError'))).toBe(true)
  })

  it('TypeError thường (bug code) hoặc cause không có code mạng → false', () => {
    expect(laLoiTamThoi(new TypeError('x is not a function'))).toBe(false)
    expect(laLoiTamThoi(new TypeError('fetch failed', { cause: Object.assign(new Error('cert'), { code: 'CERT_HAS_EXPIRED' }) }))).toBe(false)
  })
})
