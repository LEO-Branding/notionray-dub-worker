import type { ClipTho, KhachTts } from './tts.js'

// `ma` tells sinhTts which page line to show; `status` is what laLoiTamThoi / phanLoai already
// classify on (429 and 5xx retry, 401/403 are a rejected key), so no second classifier lives here.
export class LoiTtsLocal extends Error {
  constructor(
    message: string,
    readonly ma: 'local_khong_ket_noi' | 'local_giong_la' | 'local_loi',
    readonly status?: number,
  ) {
    super(message)
    this.name = 'LoiTtsLocal'
  }
}

export interface TaoKhachTtsLocalTuyChon {
  url: string
  key: string
  tenVieneu: (id: string) => string | null
  napLaiGiong: () => Promise<void>
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

const TIMEOUT_MAC_DINH_MS = 120_000
export const MODEL_VIENEU = 'vieneu-v3-turbo'

// A header-only WAV (44 bytes, no samples) is as silent as 0 bytes. Only the position of the data
// chunk is read, never its size field: streamed WAVs may leave the size as a placeholder.
export function khongCoMau(du: Uint8Array): boolean {
  if (du.byteLength === 0) return true
  const chu = (o: number): string => String.fromCharCode(...du.subarray(o, o + 4))
  if (du.byteLength < 12 || chu(0) !== 'RIFF') return false
  const dv = new DataView(du.buffer, du.byteOffset, du.byteLength)
  for (let o = 12; o + 8 <= du.byteLength; ) {
    if (chu(o) === 'data') return du.byteLength <= o + 8
    o += 8 + dv.getUint32(o + 4, true) + (dv.getUint32(o + 4, true) % 2)
  }
  return false
}

export function taoKhachTtsLocal(o: TaoKhachTtsLocalTuyChon): KhachTts {
  const fetchImpl = o.fetchImpl ?? fetch
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MAC_DINH_MS

  // Network failures (TypeError `fetch failed`, TimeoutError) are deliberately not caught: the
  // original error keeps its `cause`, which laLoiMangFetch needs and the worker log prints.
  async function goi(text: string, ten: string): Promise<{ du: Uint8Array } | { loi: LoiTtsLocal; giongLa: boolean }> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (o.key !== '') headers.authorization = `Bearer ${o.key}`
    const res = await fetchImpl(`${o.url}/v1/audio/speech`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: MODEL_VIENEU, input: text, voice: ten, response_format: 'wav' }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (res.ok) return { du: new Uint8Array(await res.arrayBuffer()) }
    const noiDung = await res.text()
    const giongLa = res.status === 400 && noiDung.includes('unknown voice')
    return { loi: new LoiTtsLocal(`VieNeu HTTP ${res.status}: ${noiDung.slice(0, 200)}`, giongLa ? 'local_giong_la' : 'local_loi', res.status), giongLa }
  }

  async function doc(text: string, giong: string): Promise<ClipTho> {
    const ten = o.tenVieneu(giong)
    if (ten === null) throw new LoiTtsLocal(`Giọng local không có trong kho: ${giong}`, 'local_giong_la', 400)

    let kq = await goi(text, ten)
    // The sidecar loses its voices on restart; one reload covers that without looping on a
    // voice that really is gone.
    if ('loi' in kq && kq.giongLa) {
      await o.napLaiGiong()
      kq = await goi(text, ten)
    }
    if ('loi' in kq) throw kq.loi
    if (khongCoMau(kq.du)) throw new LoiTtsLocal('VieNeu trả về audio rỗng', 'local_loi')
    return { du: kq.du, dinhDang: 'wav' }
  }

  return { doc }
}
