import { describe, expect, it, vi } from 'vitest'
import { taoKhachChatDeepseek, type ClientChatDeepseek } from './deepseek.js'
import { HE_THONG, LoiDich, SCHEMA } from './openai.js'

function clientGia(phanHoi: unknown): { client: ClientChatDeepseek; create: ReturnType<typeof vi.fn> } {
  const create = vi.fn().mockResolvedValue(phanHoi)
  return { client: { chat: { completions: { create } } } as unknown as ClientChatDeepseek, create }
}

function luaChon(content: string | null, finish_reason = 'stop'): unknown {
  return { choices: [{ message: { content }, finish_reason }] }
}

describe('taoKhachChatDeepseek', () => {
  it('khởi tạo thật được, tên DeepSeek + biến DEEPSEEK_API_KEY', () => {
    const k = taoKhachChatDeepseek('sk-fake', 'deepseek-flash')
    expect(k).toMatchObject({ ten: 'DeepSeek', bienKhoa: 'DEEPSEEK_API_KEY' })
  })

  // DeepSeek has no json_schema mode: json_object + the schema spelled out in the system prompt,
  // and thinking (on by default) is turned off — a translation needs none of it.
  it('gửi json_object, tắt thinking, schema nằm trong system', async () => {
    const { client, create } = clientGia(luaChon('{"dich":[]}'))
    const k = taoKhachChatDeepseek('sk', 'deepseek-flash', client)
    await expect(k.taoJson(HE_THONG, '{"cau":[]}', SCHEMA)).resolves.toBe('{"dich":[]}')
    const body = create.mock.calls[0]?.[0] as Record<string, unknown>
    expect(body).toMatchObject({ model: 'deepseek-flash', response_format: { type: 'json_object' }, thinking: { type: 'disabled' } })
    const messages = body['messages'] as { role: string; content: string }[]
    expect(messages[0]?.role).toBe('system')
    expect(messages[0]?.content).toContain(HE_THONG)
    expect(messages[0]?.content).toContain(JSON.stringify(SCHEMA))
    expect(messages[1]).toEqual({ role: 'user', content: '{"cau":[]}' })
  })

  it('content null (lỗi rỗng đã biết của DeepSeek) → chuỗi rỗng để tầng lô coi là sai định dạng và thử lại', async () => {
    const { client } = clientGia(luaChon(null))
    await expect(taoKhachChatDeepseek('sk', 'm', client).taoJson('s', 'u', {})).resolves.toBe('')
  })

  it('finish_reason length → LoiDich "DeepSeek trả về bị cắt"', async () => {
    const { client } = clientGia(luaChon('{"dich":[', 'length'))
    await expect(taoKhachChatDeepseek('sk', 'm', client).taoJson('s', 'u', {})).rejects.toMatchObject({
      constructor: LoiDich,
      message: 'DeepSeek trả về bị cắt vì quá dài — xem log worker',
    })
  })
})
