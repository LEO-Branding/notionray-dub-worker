import Anthropic from '@anthropic-ai/sdk'
import { LoiDich, type KhachChat } from './openai.js'

export type ClientChatAnthropic = Pick<Anthropic, 'messages'>

const TEN = 'Anthropic'
// Longer than the OpenAI 60 s: current Claude models always think before answering, even at
// effort low. Still far below the server's 30-min task TTL; retrying stays dichBatch's job.
const TIMEOUT_MS = 120_000
const MAX_TOKENS = 16_000

export function taoKhachChatAnthropic(apiKey: string, model: string, client?: ClientChatAnthropic): KhachChat {
  const c = client ?? new Anthropic({ apiKey, timeout: TIMEOUT_MS, maxRetries: 0 })

  async function taoJson(system: string, user: string, schema: object): Promise<string> {
    const res = await c.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: schema as Record<string, unknown> } },
    })
    if (res.stop_reason === 'refusal') {
      throw new LoiDich(`${TEN} từ chối dịch nội dung này`, { cause: new Error(`refusal: ${res.stop_details?.category ?? 'không rõ'}`) })
    }
    if (res.stop_reason === 'max_tokens') {
      throw new LoiDich(`${TEN} trả về bị cắt vì quá dài — xem log worker`, { cause: new Error('stop_reason=max_tokens') })
    }
    return res.content.flatMap((khoi) => (khoi.type === 'text' ? [khoi.text] : [])).join('')
  }

  return { ten: TEN, bienKhoa: 'ANTHROPIC_API_KEY', taoJson }
}
