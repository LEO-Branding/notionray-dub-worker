import type { CauHinh } from '../cauHinh.js'
import { taoKhachChatAnthropic } from './anthropic.js'
import { taoKhachChatDeepseek } from './deepseek.js'
import { taoKhachChatOpenai, type KhachChat } from './openai.js'

export function taoKhachChatTheoCauHinh(c: Pick<CauHinh, 'dichNhaCungCap' | 'dichKey' | 'chatModel'>): KhachChat {
  switch (c.dichNhaCungCap) {
    case 'openai':
      return taoKhachChatOpenai(c.dichKey, c.chatModel)
    case 'deepseek':
      return taoKhachChatDeepseek(c.dichKey, c.chatModel)
    case 'anthropic':
      return taoKhachChatAnthropic(c.dichKey, c.chatModel)
  }
}
