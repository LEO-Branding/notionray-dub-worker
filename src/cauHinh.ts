import { resolve } from 'node:path'

export const NHA_CUNG_CAP_DICH = ['openai', 'deepseek', 'anthropic'] as const
export type NhaCungCapDich = (typeof NHA_CUNG_CAP_DICH)[number]

export interface CauHinh {
  notionUrl: string
  notionKey: string
  openaiKey: string
  dichNhaCungCap: NhaCungCapDich
  dichKey: string
  // Model of the chosen translation provider; also part of the translation cache key.
  chatModel: string
  ttsModel: string
  cookiesPath: string | null
  cacheDir: string
  pollMs: number
  localTtsUrl: string
  localTtsKey: string
  giongDir: string
  clonePort: number
  cloneHost: string
}

const POLL_MS_TOI_THIEU = 1000

const DICH_THEO_NHA_CUNG_CAP: Record<NhaCungCapDich, { bienKhoa: string; bienModel: string; modelMacDinh: string }> = {
  openai: { bienKhoa: 'OPENAI_API_KEY', bienModel: 'OPENAI_CHAT_MODEL', modelMacDinh: 'gpt-4.1-mini' },
  deepseek: { bienKhoa: 'DEEPSEEK_API_KEY', bienModel: 'DEEPSEEK_CHAT_MODEL', modelMacDinh: 'deepseek-flash' },
  anthropic: { bienKhoa: 'ANTHROPIC_API_KEY', bienModel: 'ANTHROPIC_CHAT_MODEL', modelMacDinh: 'claude-opus-5-5' },
}

function laNhaCungCapDich(s: string): s is NhaCungCapDich {
  return (NHA_CUNG_CAP_DICH as readonly string[]).includes(s)
}

// Error message names the missing variable only — never its value, since values can be secrets.
function batBuoc(env: Record<string, string | undefined>, ten: string): string {
  const gt = env[ten]
  if (gt === undefined || gt === '') throw new Error(`Thiếu biến môi trường bắt buộc: ${ten}`)
  return gt
}

export function docCauHinh(env: Record<string, string | undefined>): CauHinh {
  const notionUrl = batBuoc(env, 'NOTION_URL').replace(/\/+$/, '')
  const notionKey = batBuoc(env, 'NOTION_KEY')
  // OPENAI_API_KEY stays required whatever DICH_PROVIDER says: OpenAI voices still use it for TTS.
  const openaiKey = batBuoc(env, 'OPENAI_API_KEY')
  const dichNhaCungCapBan = env.DICH_PROVIDER === undefined || env.DICH_PROVIDER === '' ? 'openai' : env.DICH_PROVIDER.toLowerCase()
  if (!laNhaCungCapDich(dichNhaCungCapBan)) {
    throw new Error(`DICH_PROVIDER không hợp lệ: chọn một trong ${NHA_CUNG_CAP_DICH.join(', ')}`)
  }
  const dichNhaCungCap = dichNhaCungCapBan
  const dich = DICH_THEO_NHA_CUNG_CAP[dichNhaCungCap]
  const dichKey = batBuoc(env, dich.bienKhoa)
  const modelBan = env[dich.bienModel]
  const chatModel = modelBan === undefined || modelBan === '' ? dich.modelMacDinh : modelBan
  // Paths are absolutised once here, so every TTS clip path handed to ffmpeg (the sprite join
  // takes them as inputs) is independent of the worker's cwd.
  const cacheDir = resolve(batBuoc(env, 'CACHE_DIR'))
  const ttsModel = env.OPENAI_TTS_MODEL === undefined || env.OPENAI_TTS_MODEL === '' ? 'tts-1' : env.OPENAI_TTS_MODEL
  const cookiesPath = env.YT_COOKIES_PATH === undefined || env.YT_COOKIES_PATH === '' ? null : resolve(env.YT_COOKIES_PATH)
  // `Math.max(1000, NaN)` is NaN and setTimeout(NaN) fires immediately — a typo here would turn
  // the poll loop into a hot loop against the server.
  const pollMsBan = Number(env.POLL_MS)
  const pollMs = env.POLL_MS === undefined || env.POLL_MS === '' || !Number.isFinite(pollMsBan) ? 5000 : Math.max(POLL_MS_TOI_THIEU, pollMsBan)

  const localTtsUrl = (env.LOCAL_TTS_URL === undefined || env.LOCAL_TTS_URL === '' ? 'http://vieneu:8000' : env.LOCAL_TTS_URL).replace(/\/+$/, '')
  const localTtsKey = env.LOCAL_TTS_KEY === undefined ? '' : env.LOCAL_TTS_KEY
  const giongDir = resolve(env.GIONG_DIR === undefined || env.GIONG_DIR === '' ? 'giong' : env.GIONG_DIR)
  // A typo'd or out-of-range port would make listen() throw (or bind a random one for 0) after the worker is already polling.
  const clonePortBan = Number(env.CLONE_PORT)
  const clonePort = env.CLONE_PORT === undefined || env.CLONE_PORT === '' || !Number.isInteger(clonePortBan) || clonePortBan < 1 || clonePortBan > 65535 ? 8790 : clonePortBan

  // The clone page has no login and a client can forge the Host header it checks, so a native run binds
  // loopback; only the container binds all interfaces, behind compose's 127.0.0.1-only publish.
  const cloneHost = env.CLONE_HOST === undefined || env.CLONE_HOST === '' ? '127.0.0.1' : env.CLONE_HOST

  return { notionUrl, notionKey, openaiKey, dichNhaCungCap, dichKey, chatModel, ttsModel, cookiesPath, cacheDir, pollMs, localTtsUrl, localTtsKey, giongDir, clonePort, cloneHost }
}
