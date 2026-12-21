import { nhaCungCapTts } from './longTieng/tts.js'

// Translation pricing per 1M tokens (USD), [input, output], for the default model of each
// provider plus the obvious alternates. The estimate treats a subtitle line's char count as both
// the input AND output token budget — a same-length echo, good enough for the rough post-task
// advisory figure in the `[tien]` log line, not an exact accounting one. DeepSeek is listed at
// its peak rate (off-peak is half); Claude's thinking tokens are not counted, so its figure is a floor.
const GIA_DICH: Record<string, [number, number]> = {
  'gpt-4.1-mini': [0.4, 1.6],
  'deepseek-flash': [0.3, 1.2],
  'deepseek-v4-pro': [1.32, 3.96],
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
}
// tts-1 pricing is per character, not per token.
const GIA_TTS1 = 15

export function uocPhuDe(soKyTu: number, model: string): number | null {
  const gia = GIA_DICH[model]
  if (gia === undefined) return null
  return ((soKyTu / 4) * (gia[0] + gia[1])) / 1_000_000
}

// The local VieNeu sidecar bills nothing; only OpenAI voices carry the tts-1 per-character rate.
export function uocLongTieng(soKyTu: number, giong: string): number {
  if (nhaCungCapTts(giong) !== 'openai') return 0
  return (soKyTu * GIA_TTS1) / 1_000_000
}

export function dinhDangTien(usd: number | null): string {
  if (usd === null) return '?'
  return `$${usd.toFixed(3)}`
}
