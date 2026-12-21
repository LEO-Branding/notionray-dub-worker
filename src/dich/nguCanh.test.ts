import { describe, expect, it, vi } from 'vitest'
import { taoKhachChatAnthropic, type ClientChatAnthropic } from './anthropic.js'
import { taoKhachChatDeepseek, type ClientChatDeepseek } from './deepseek.js'
import { HE_THONG, PHIEN_BAN_PROMPT, dichBatch, dichTatCa, type KhachChat } from './openai.js'

const TRA_LOI = JSON.stringify({ dich: [{ i: 0, vi: 'một' }, { i: 1, vi: 'hai' }] })
const NGU_CANH = { toiDa: [9, 4], truoc: [{ en: 'Hi.', vi: 'Chào.' }], tieuDe: 'How to Cook Rice' }
const USER_MONG_DOI = {
  n: 2,
  cau: [{ i: 0, en: 'one', toiDa: 9 }, { i: 1, en: 'two', toiDa: 4 }],
  truoc: [{ en: 'Hi.', vi: 'Chào.' }],
  tieuDe: 'How to Cook Rice',
}

// Translates every line it gets as `[en]` and records each parsed user message.
function khachGhiLai(): { k: KhachChat; user: () => Record<string, unknown>[] } {
  const taoJson = vi.fn(async (_system: string, user: string) => {
    const { cau } = JSON.parse(user) as { cau: { i: number; en: string }[] }
    return JSON.stringify({ dich: cau.map((c) => ({ i: c.i, vi: `[${c.en}]` })) })
  })
  return {
    k: { ten: 'OpenAI', bienKhoa: 'OPENAI_API_KEY', taoJson },
    user: () => taoJson.mock.calls.map(([, u]) => JSON.parse(u) as Record<string, unknown>),
  }
}

describe('prompt dịch có ngữ cảnh', () => {
  it('HE_THONG tiếng Anh giải thích truoc (chỉ là ngữ cảnh), tieuDe và toiDa; hợp đồng trả về không đổi', () => {
    expect(PHIEN_BAN_PROMPT).toBe(2)
    expect(HE_THONG).toMatch(/^You translate English subtitle lines/)
    expect(HE_THONG).not.toMatch(/[àáảãạđ]/i)
    for (const tu of ['truoc', 'tieuDe', 'toiDa', 'syllable']) expect(HE_THONG).toContain(tu)
    expect(HE_THONG).toContain('{"dich": [{"i": number, "vi": string}]}')
  })

  it('dichBatch không có ngữ cảnh → user chỉ có {n, cau:[{i, en}]}', async () => {
    const { k, user } = khachGhiLai()
    await dichBatch(['one'], k)
    expect(user()).toEqual([{ n: 1, cau: [{ i: 0, en: 'one' }] }])
  })

  it('OpenAI (KhachChat): user mang truoc, tieuDe, toiDa', async () => {
    const taoJson = vi.fn().mockResolvedValue(TRA_LOI)
    await expect(dichBatch(['one', 'two'], { ten: 'OpenAI', bienKhoa: 'OPENAI_API_KEY', taoJson }, undefined, NGU_CANH)).resolves.toEqual(['một', 'hai'])
    expect(JSON.parse(taoJson.mock.calls[0]?.[1] as string)).toEqual(USER_MONG_DOI)
  })

  it('Anthropic: message user mang truoc, tieuDe, toiDa', async () => {
    const create = vi.fn().mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: TRA_LOI }] })
    const k = taoKhachChatAnthropic('sk', 'claude-haiku-5-5', { messages: { create } } as unknown as ClientChatAnthropic)
    await expect(dichBatch(['one', 'two'], k, undefined, NGU_CANH)).resolves.toEqual(['một', 'hai'])
    const body = create.mock.calls[0]?.[0] as { system: string; messages: { content: string }[] }
    expect(body.system).toBe(HE_THONG)
    expect(JSON.parse(body.messages[0]?.content as string)).toEqual(USER_MONG_DOI)
  })

  it('DeepSeek: message user mang truoc, tieuDe, toiDa', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: TRA_LOI }, finish_reason: 'stop' }] })
    const k = taoKhachChatDeepseek('sk', 'deepseek-flash', { chat: { completions: { create } } } as unknown as ClientChatDeepseek)
    await expect(dichBatch(['one', 'two'], k, undefined, NGU_CANH)).resolves.toEqual(['một', 'hai'])
    const body = create.mock.calls[0]?.[0] as { messages: { content: string }[] }
    expect(body.messages[0]?.content).toContain(HE_THONG)
    expect(JSON.parse(body.messages[1]?.content as string)).toEqual(USER_MONG_DOI)
  })
})

describe('dichTatCa có ngữ cảnh', () => {
  it('lô sau mang tới 3 dòng dịch gần nhất trong truoc; mọi lô mang tieuDe; toiDa cắt theo lô', async () => {
    const { k, user } = khachGhiLai()
    const ketQua = await dichTatCa(['a', 'b', 'c', 'd', 'e'], k, 2, undefined, undefined, { toiDa: [1, 2, 3, 4, 5], tieuDe: 'T' })
    expect(ketQua).toEqual(['[a]', '[b]', '[c]', '[d]', '[e]'])
    expect(user()).toEqual([
      { n: 2, tieuDe: 'T', cau: [{ i: 0, en: 'a', toiDa: 1 }, { i: 1, en: 'b', toiDa: 2 }] },
      { n: 2, tieuDe: 'T', cau: [{ i: 0, en: 'c', toiDa: 3 }, { i: 1, en: 'd', toiDa: 4 }], truoc: [{ en: 'a', vi: '[a]' }, { en: 'b', vi: '[b]' }] },
      { n: 1, tieuDe: 'T', cau: [{ i: 0, en: 'e', toiDa: 5 }], truoc: [{ en: 'b', vi: '[b]' }, { en: 'c', vi: '[c]' }, { en: 'd', vi: '[d]' }] },
    ])
  })

  it('tách lô khi sai định dạng → nửa sau lấy truoc từ nửa đầu, toiDa đi theo từng dòng', async () => {
    const taoJson = vi.fn(async (_system: string, user: string) => {
      const { cau } = JSON.parse(user) as { cau: { i: number; en: string }[] }
      // The whole 4-line batch keeps coming back one item short; halves are fine.
      const tra = cau.length === 4 ? cau.slice(1) : cau
      return JSON.stringify({ dich: tra.map((c) => ({ i: c.i, vi: `[${c.en}]` })) })
    })
    const k: KhachChat = { ten: 'OpenAI', bienKhoa: 'OPENAI_API_KEY', taoJson }
    const ketQua = await dichTatCa(['a', 'b', 'c', 'd'], k, 50, vi.fn().mockResolvedValue(undefined), undefined, { toiDa: [1, 2, 3, 4] })
    expect(ketQua).toEqual(['[a]', '[b]', '[c]', '[d]'])
    const user = taoJson.mock.calls.map(([, u]) => JSON.parse(u) as Record<string, unknown>)
    expect(user.slice(2)).toEqual([
      { n: 2, cau: [{ i: 0, en: 'a', toiDa: 1 }, { i: 1, en: 'b', toiDa: 2 }] },
      { n: 2, cau: [{ i: 0, en: 'c', toiDa: 3 }, { i: 1, en: 'd', toiDa: 4 }], truoc: [{ en: 'a', vi: '[a]' }, { en: 'b', vi: '[b]' }] },
    ])
  })

  it('toiDa lệch độ dài với cau → ném ngay (lỗi lập trình, mọi lô sau sẽ lệch ngân sách)', async () => {
    const { k } = khachGhiLai()
    await expect(dichTatCa(['a', 'b'], k, 50, undefined, undefined, { toiDa: [1] })).rejects.toThrow('toiDa')
  })
})
