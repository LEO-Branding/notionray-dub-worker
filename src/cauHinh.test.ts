import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { docCauHinh } from './cauHinh.js'

const day = { NOTION_URL: 'https://x', NOTION_KEY: 'nk:a:b', OPENAI_API_KEY: 'sk', CACHE_DIR: '/tmp/c' }
describe('docCauHinh', () => {
  it('đủ biến → config với mặc định', () => {
    expect(docCauHinh(day)).toEqual({ notionUrl: 'https://x', notionKey: 'nk:a:b', openaiKey: 'sk', dichNhaCungCap: 'openai', dichKey: 'sk', chatModel: 'gpt-4.1-mini', ttsModel: 'tts-1', cookiesPath: null, cacheDir: resolve('/tmp/c'), pollMs: 5000, localTtsUrl: 'http://vieneu:8000', localTtsKey: '', giongDir: resolve('giong'), clonePort: 8790, cloneHost: '127.0.0.1' })
  })
  it('CLONE_HOST mặc định loopback (npm start không mở trang clone ra LAN); compose đặt 0.0.0.0', () => {
    expect(docCauHinh({ ...day, CLONE_HOST: '' }).cloneHost).toBe('127.0.0.1')
    expect(docCauHinh({ ...day, CLONE_HOST: '0.0.0.0' }).cloneHost).toBe('0.0.0.0')
  })
  it('LOCAL_TTS_URL bỏ dấu / cuối; LOCAL_TTS_KEY, GIONG_DIR (tuyệt đối), CLONE_PORT đọc từ env', () => {
    expect(docCauHinh({ ...day, LOCAL_TTS_URL: 'http://x:9/', LOCAL_TTS_KEY: 'k', GIONG_DIR: 'g/d', CLONE_PORT: '9000' })).toMatchObject({
      localTtsUrl: 'http://x:9',
      localTtsKey: 'k',
      giongDir: resolve('g/d'),
      clonePort: 9000,
    })
  })
  it('CLONE_PORT không phải số / ngoài 1–65535 → về mặc định 8790; biến rỗng → mặc định', () => {
    expect(docCauHinh({ ...day, CLONE_PORT: 'abc' }).clonePort).toBe(8790)
    expect(docCauHinh({ ...day, CLONE_PORT: '0' }).clonePort).toBe(8790)
    expect(docCauHinh({ ...day, CLONE_PORT: '70000' }).clonePort).toBe(8790)
    expect(docCauHinh({ ...day, LOCAL_TTS_URL: '', LOCAL_TTS_KEY: '', GIONG_DIR: '' })).toMatchObject({ localTtsUrl: 'http://vieneu:8000', localTtsKey: '', giongDir: resolve('giong') })
  })
  it('thiếu NOTION_KEY → ném lỗi nêu tên biến, không in giá trị nào', () => {
    expect(() => docCauHinh({ ...day, NOTION_KEY: '' })).toThrow(/NOTION_KEY/)
  })
  it('bỏ dấu / cuối NOTION_URL, POLL_MS < 1000 bị kẹp về 1000', () => {
    expect(docCauHinh({ ...day, NOTION_URL: 'https://x/', POLL_MS: '10' })).toMatchObject({ notionUrl: 'https://x', pollMs: 1000 })
  })
  it('POLL_MS không phải số → về mặc định 5000, không thành NaN', () => {
    expect(docCauHinh({ ...day, POLL_MS: 'abc' }).pollMs).toBe(5000)
    expect(docCauHinh({ ...day, POLL_MS: 'Infinity' }).pollMs).toBe(5000)
  })
  it('DICH_PROVIDER=deepseek → khoá DEEPSEEK_API_KEY, model mặc định deepseek-flash, DEEPSEEK_CHAT_MODEL ghi đè', () => {
    expect(docCauHinh({ ...day, DICH_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'ds' })).toMatchObject({ dichNhaCungCap: 'deepseek', dichKey: 'ds', chatModel: 'deepseek-flash' })
    expect(docCauHinh({ ...day, DICH_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'ds', DEEPSEEK_CHAT_MODEL: 'deepseek-v4-pro' }).chatModel).toBe('deepseek-v4-pro')
  })
  it('DICH_PROVIDER=anthropic → khoá ANTHROPIC_API_KEY, model mặc định claude-opus-5-5, ANTHROPIC_CHAT_MODEL ghi đè', () => {
    expect(docCauHinh({ ...day, DICH_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'ak' })).toMatchObject({ dichNhaCungCap: 'anthropic', dichKey: 'ak', chatModel: 'claude-opus-5-5' })
    expect(docCauHinh({ ...day, DICH_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'ak', ANTHROPIC_CHAT_MODEL: 'claude-haiku-5-5' }).chatModel).toBe('claude-haiku-5-5')
  })
  it('nhà cung cấp đã chọn thiếu khoá → ném lỗi nêu tên biến khoá đó', () => {
    expect(() => docCauHinh({ ...day, DICH_PROVIDER: 'deepseek' })).toThrow(/DEEPSEEK_API_KEY/)
    expect(() => docCauHinh({ ...day, DICH_PROVIDER: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/)
  })
  it('DICH_PROVIDER lạ → ném lỗi liệt kê giá trị hợp lệ; chữ hoa vẫn nhận', () => {
    expect(() => docCauHinh({ ...day, DICH_PROVIDER: 'gemini' })).toThrow(/DICH_PROVIDER.*openai, deepseek, anthropic/)
    expect(docCauHinh({ ...day, DICH_PROVIDER: 'DeepSeek', DEEPSEEK_API_KEY: 'ds' }).dichNhaCungCap).toBe('deepseek')
  })
  it('CACHE_DIR và YT_COOKIES_PATH tương đối → tuyệt đối theo cwd', () => {
    const c = docCauHinh({ ...day, CACHE_DIR: './cache', YT_COOKIES_PATH: 'cookies/youtube.txt' })
    expect(c.cacheDir).toBe(resolve('./cache'))
    expect(c.cookiesPath).toBe(resolve('cookies/youtube.txt'))
  })
})
