import { describe, expect, it, vi } from 'vitest'
import { taoKhachChatAnthropic, type ClientChatAnthropic } from './anthropic.js'
import { LoiDich, SCHEMA } from './openai.js'

function clientGia(phanHoi: unknown): { client: ClientChatAnthropic; create: ReturnType<typeof vi.fn> } {
  const create = vi.fn().mockResolvedValue(phanHoi)
  return { client: { messages: { create } } as unknown as ClientChatAnthropic, create }
}

describe('taoKhachChatAnthropic', () => {
  it('khởi tạo thật được, tên Anthropic + biến ANTHROPIC_API_KEY', () => {
    const k = taoKhachChatAnthropic('sk-ant-fake', 'claude-opus-5-5')
    expect(k).toMatchObject({ ten: 'Anthropic', bienKhoa: 'ANTHROPIC_API_KEY' })
  })

  it('gửi structured output json_schema + effort low; ghép các khối text, bỏ khối thinking', async () => {
    const { client, create } = clientGia({
      stop_reason: 'end_turn',
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text: '{"dich":' },
        { type: 'text', text: '[]}' },
      ],
    })
    const k = taoKhachChatAnthropic('sk', 'claude-opus-5-5', client)
    await expect(k.taoJson('hệ thống', '{"cau":[]}', SCHEMA)).resolves.toBe('{"dich":[]}')
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      model: 'claude-opus-5-5',
      system: 'hệ thống',
      messages: [{ role: 'user', content: '{"cau":[]}' }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    })
  })

  it.each([
    ['refusal', 'Anthropic từ chối dịch nội dung này'],
    ['max_tokens', 'Anthropic trả về bị cắt vì quá dài — xem log worker'],
  ])('stop_reason %s → LoiDich "%s"', async (stop_reason, message) => {
    const { client } = clientGia({ stop_reason, content: [{ type: 'text', text: '{"dich":[' }] })
    await expect(taoKhachChatAnthropic('sk', 'm', client).taoJson('s', 'u', {})).rejects.toMatchObject({ constructor: LoiDich, message })
  })
})
