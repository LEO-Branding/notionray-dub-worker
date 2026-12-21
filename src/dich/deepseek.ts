import OpenAI from 'openai'
import { LoiDich, type KhachChat } from './openai.js'

export type ClientChatDeepseek = Pick<OpenAI, 'chat'>

const TEN = 'DeepSeek'
// Same reasoning as the OpenAI client: one hung call must not outlive the server's task TTL,
// and retrying is dichBatch's job.
const TIMEOUT_MS = 60_000
// A 50-line batch comes back as ~3k tokens; the headroom keeps finish_reason=length rare.
const MAX_TOKENS = 8192

// DeepSeek speaks the OpenAI wire format but only offers `json_object`, not `json_schema`, so the
// schema travels in the system prompt (which must also mention "json" for JSON mode to engage).
// Thinking is on by default for every DeepSeek model and buys nothing for line-by-line translation.
export function taoKhachChatDeepseek(apiKey: string, model: string, client?: ClientChatDeepseek): KhachChat {
  const c = client ?? new OpenAI({ apiKey, baseURL: 'https://api.deepseek.com', timeout: TIMEOUT_MS, maxRetries: 0 })

  async function taoJson(system: string, user: string, schema: object): Promise<string> {
    const body = {
      model,
      max_tokens: MAX_TOKENS,
      messages: [
        { role: 'system', content: `${system}\nReply with json matching this JSON Schema: ${JSON.stringify(schema)}` },
        { role: 'user', content: user },
      ],
      response_format: { type: 'json_object' },
      thinking: { type: 'disabled' },
    }
    const res = await c.chat.completions.create(body as OpenAI.ChatCompletionCreateParamsNonStreaming)
    const lua = res.choices[0]
    if (lua === undefined) throw new LoiDich(`${TEN} trả về rỗng — xem log worker`, { cause: new Error('choices rỗng') })
    if (lua.finish_reason === 'length') {
      throw new LoiDich(`${TEN} trả về bị cắt vì quá dài — xem log worker`, { cause: new Error('finish_reason=length') })
    }
    // DeepSeek documents that JSON mode "may occasionally return empty content"; '' reaches
    // phanTich as a format mismatch, which dichBatch already retries.
    return lua.message.content ?? ''
  }

  return { ten: TEN, bienKhoa: 'DEEPSEEK_API_KEY', taoJson }
}
