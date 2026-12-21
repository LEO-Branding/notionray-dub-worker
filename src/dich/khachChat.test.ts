import { describe, expect, it } from 'vitest'
import { taoKhachChatTheoCauHinh } from './khachChat.js'

describe('taoKhachChatTheoCauHinh', () => {
  it.each([
    ['openai', 'OpenAI', 'OPENAI_API_KEY'],
    ['deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY'],
    ['anthropic', 'Anthropic', 'ANTHROPIC_API_KEY'],
  ] as const)('%s → khách %s', (dichNhaCungCap, ten, bienKhoa) => {
    expect(taoKhachChatTheoCauHinh({ dichNhaCungCap, dichKey: 'k', chatModel: 'm' })).toMatchObject({ ten, bienKhoa })
  })
})
