import { describe, expect, it, vi } from 'vitest'
import { LoiTtsLocal, taoKhachTtsLocal } from './ttsLocal.js'

const URL_LOCAL = 'http://vieneu:8000'
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4])

function loiVieneu(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message, type: 'invalid_request_error', code: status } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function wav(): Response {
  return new Response(WAV, { status: 200, headers: { 'content-type': 'audio/wav' } })
}

function taoFetchGia(traLoi: (Response | Error)[]): { fetchImpl: typeof fetch; goi: { url: string; init: RequestInit | undefined }[] } {
  const goi: { url: string; init: RequestInit | undefined }[] = []
  let k = 0
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    goi.push({ url: String(input), init })
    const r = traLoi[k++]
    if (r === undefined) throw new Error(`fetch giả: hết câu trả lời ở lần ${k}`)
    if (r instanceof Error) throw r
    return r
  }) as unknown as typeof fetch
  return { fetchImpl, goi }
}

function taoKhach(traLoi: (Response | Error)[], over: { key?: string; tenVieneu?: (id: string) => string | null } = {}) {
  const { fetchImpl, goi } = taoFetchGia(traLoi)
  const napLaiGiong = vi.fn(async () => undefined)
  const khach = taoKhachTtsLocal({
    url: URL_LOCAL,
    key: over.key ?? '',
    tenVieneu: over.tenVieneu ?? ((id) => id.slice('local:'.length)),
    napLaiGiong,
    fetchImpl,
  })
  return { khach, goi, napLaiGiong, fetchImpl }
}

describe('taoKhachTtsLocal.doc', () => {
  it('POST /v1/audio/speech với body VieNeu, trả wav đúng byte', async () => {
    const { khach, goi } = taoKhach([wav()])

    const r = await khach.doc('xin chào', 'local:minh-ab12')

    expect(r.dinhDang).toBe('wav')
    expect(r.du).toEqual(WAV)
    expect(goi).toHaveLength(1)
    expect(goi[0]?.url).toBe(`${URL_LOCAL}/v1/audio/speech`)
    expect(goi[0]?.init?.method).toBe('POST')
    expect(JSON.parse(String(goi[0]?.init?.body))).toEqual({ model: 'vieneu-v3-turbo', input: 'xin chào', voice: 'minh-ab12', response_format: 'wav' })
  })

  it('WAV chỉ có header 44 byte (không mẫu âm thanh) bị từ chối như 0 byte', async () => {
    const header = new Uint8Array(44)
    header.set([0x52, 0x49, 0x46, 0x46], 0)
    header.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8)
    header[16] = 16
    header.set([0x64, 0x61, 0x74, 0x61], 36)
    const { khach } = taoKhach([new Response(header, { status: 200 })])
    await expect(khach.doc('a', 'local:x-1234')).rejects.toMatchObject({ ma: 'local_loi' })
    const { khach: rong } = taoKhach([new Response(new Uint8Array(0), { status: 200 })])
    await expect(rong.doc('a', 'local:x-1234')).rejects.toMatchObject({ ma: 'local_loi' })
  })

  it('WAV có mẫu sau header 44 byte được nhận', async () => {
    const du = new Uint8Array(48)
    du.set([0x52, 0x49, 0x46, 0x46], 0)
    du.set([0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20], 8)
    du[16] = 16
    du.set([0x64, 0x61, 0x74, 0x61], 36)
    const { khach } = taoKhach([new Response(du, { status: 200 })])
    expect((await khach.doc('a', 'local:x-1234')).du).toEqual(du)
  })

  it('key rỗng → không gửi Authorization; có key → Bearer', async () => {
    const khongKey = taoKhach([wav()])
    await khongKey.khach.doc('a', 'local:x-1234')
    expect(new Headers(khongKey.goi[0]?.init?.headers).has('authorization')).toBe(false)

    const coKey = taoKhach([wav()], { key: 'k-test' })
    await coKey.khach.doc('a', 'local:x-1234')
    expect(new Headers(coKey.goi[0]?.init?.headers).get('authorization')).toBe('Bearer k-test')
  })

  it('unknown voice → napLaiGiong một lần rồi thử lại, lần sau thành công', async () => {
    const { khach, goi, napLaiGiong } = taoKhach([loiVieneu(400, "unknown voice 'x-1234'; see GET /v1/voices"), wav()])

    const r = await khach.doc('a', 'local:x-1234')

    expect(r.dinhDang).toBe('wav')
    expect(napLaiGiong).toHaveBeenCalledTimes(1)
    expect(goi).toHaveLength(2)
  })

  it('unknown voice hai lần → local_giong_la, chỉ nạp lại một lần', async () => {
    const un = "unknown voice 'x-1234'; see GET /v1/voices"
    const { khach, goi, napLaiGiong } = taoKhach([loiVieneu(400, un), loiVieneu(400, un)])

    await expect(khach.doc('a', 'local:x-1234')).rejects.toMatchObject({ constructor: LoiTtsLocal, ma: 'local_giong_la', status: 400 })
    expect(napLaiGiong).toHaveBeenCalledTimes(1)
    expect(goi).toHaveLength(2)
  })

  it('tenVieneu trả null → local_giong_la (400), không gọi fetch', async () => {
    const { khach, fetchImpl } = taoKhach([], { tenVieneu: () => null })

    await expect(khach.doc('a', 'local:lạ-0000')).rejects.toMatchObject({ constructor: LoiTtsLocal, ma: 'local_giong_la', status: 400 })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('503 và 429 → throw kèm status (tạm thời, sinhTts sẽ retry)', async () => {
    for (const status of [503, 429]) {
      const { khach } = taoKhach([loiVieneu(status, 'engine down')])
      await expect(khach.doc('a', 'local:x-1234')).rejects.toMatchObject({ constructor: LoiTtsLocal, ma: 'local_loi', status })
    }
  })

  it('400 khác (không phải unknown voice) → local_loi kèm status, không nạp lại giọng', async () => {
    const { khach, napLaiGiong } = taoKhach([loiVieneu(400, 'input too long')])

    await expect(khach.doc('a', 'local:x-1234')).rejects.toMatchObject({ constructor: LoiTtsLocal, ma: 'local_loi', status: 400 })
    expect(napLaiGiong).not.toHaveBeenCalled()
  })

  it('fetch ném lỗi mạng → ném lại đúng lỗi gốc (còn nguyên cause)', async () => {
    const loi = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
    const { khach } = taoKhach([loi])

    await expect(khach.doc('a', 'local:x-1234')).rejects.toBe(loi)
  })
})
