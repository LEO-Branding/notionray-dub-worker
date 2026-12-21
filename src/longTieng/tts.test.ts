import { describe, expect, it, vi } from 'vitest'
import type { Cache } from '../cache/tepCache.js'
import { hashTts } from '../cache/tepCache.js'
import type { Doan } from '../bang.js'
import type { DinhDangClip } from './amThanh.js'
import { LoiTts, sinhTts, taoKhachTtsOpenai, taoKhachTtsTheoGiong, type KhachTts } from './tts.js'

const VIDEO_ID = 'dQw4w9WgXcQ'
const MODEL = 'tts-1'
const GIONG = 'alloy'

function taoDoan(i: number, goc: string, viet: string): Doan {
  return { i, batDauMs: i * 1000, ketThucMs: i * 1000 + 900, goc, viet }
}

// In-memory stand-in for tepCache.ts's Cache — docJson/ghiJson are unused by sinhTts.
function taoFakeCache(coSan: Set<string> = new Set()): Cache {
  return {
    async docJson(): Promise<null> {
      throw new Error('không dùng trong test này')
    },
    async ghiJson(): Promise<void> {
      throw new Error('không dùng trong test này')
    },
    duongTts(videoId: string, hash: string): string {
      return `/cache/${videoId}/tts/${hash}.m4a`
    },
    async coTts(videoId: string, hash: string): Promise<boolean> {
      return coSan.has(`${videoId}/${hash}`)
    },
  }
}

// Same as taoFakeCache, except coTts throws (e.g. EACCES/EIO from fs.stat) for one specific
// hash — used to prove a non-retryable cache-layer error is treated as an item failure, not a
// raw exception that skips the LoiTts path.
function taoFakeCacheLoiCoTts(hashLoi: string): Cache {
  return {
    async docJson(): Promise<null> {
      throw new Error('không dùng trong test này')
    },
    async ghiJson(): Promise<void> {
      throw new Error('không dùng trong test này')
    },
    duongTts(videoId: string, hash: string): string {
      return `/cache/${videoId}/tts/${hash}.m4a`
    },
    async coTts(videoId: string, hash: string): Promise<boolean> {
      if (hash === hashLoi) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      return false
    },
  }
}

function taoGhiTep(): { ghiTep: (p: string, du: Uint8Array, dinhDang: DinhDangClip) => Promise<void>; goi: [string, Uint8Array, DinhDangClip][] } {
  const goi: [string, Uint8Array, DinhDangClip][] = []
  return {
    goi,
    async ghiTep(p: string, du: Uint8Array, dinhDang: DinhDangClip): Promise<void> {
      goi.push([p, du, dinhDang])
    },
  }
}

describe('taoKhachTtsOpenai', () => {
  // Construction only — actually calling doc would hit the real OpenAI API.
  it('khởi tạo được, trả về đối tượng có doc', () => {
    const k = taoKhachTtsOpenai('sk-fake', MODEL)
    expect(typeof k.doc).toBe('function')
  })
})

describe('sinhTts', () => {
  it('cache trúng → không gọi khach.doc, trả tep từ cache.duongTts', async () => {
    const text = 'hello world'
    const hash = hashTts(MODEL, GIONG, text)
    const cache = taoFakeCache(new Set([`${VIDEO_ID}/${hash}`]))
    const khach: KhachTts = { doc: vi.fn() }
    const { ghiTep, goi } = taoGhiTep()

    const r = await sinhTts([taoDoan(0, text, text)], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach, ghiTep })

    expect(r).toEqual([{ i: 0, tep: cache.duongTts(VIDEO_ID, hash) }])
    expect(khach.doc).not.toHaveBeenCalled()
    expect(goi).toHaveLength(0)
  })

  it('viet rỗng → dùng goc làm text (cảnh báo, không throw)', async () => {
    const goc = 'original line'
    const hash = hashTts(MODEL, GIONG, goc)
    const cache = taoFakeCache()
    const doc = vi.fn().mockResolvedValue({ du: new Uint8Array([1, 2, 3]), dinhDang: 'aac' })
    const { ghiTep, goi } = taoGhiTep()
    const canhBao = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const r = await sinhTts([taoDoan(0, goc, '   ')], GIONG, {
      cache,
      videoId: VIDEO_ID,
      model: MODEL,
      khach: { doc },
      ghiTep,
    })

    expect(doc).toHaveBeenCalledWith(goc, GIONG)
    expect(r).toEqual([{ i: 0, tep: cache.duongTts(VIDEO_ID, hash) }])
    expect(goi).toEqual([[cache.duongTts(VIDEO_ID, hash), new Uint8Array([1, 2, 3]), 'aac']])
    expect(canhBao).toHaveBeenCalledTimes(1)
    expect(canhBao.mock.calls[0]?.[0]).toContain('0')
    canhBao.mockRestore()
  })

  it('cả goc lẫn viet rỗng → bỏ qua dòng đó (không gọi khach.doc với ""), các dòng khác vẫn có, không throw', async () => {
    const cache = taoFakeCache()
    const doc = vi.fn().mockResolvedValue({ du: new Uint8Array([1]), dinhDang: 'aac' })
    const { ghiTep } = taoGhiTep()
    const log = vi.fn()

    const r = await sinhTts([taoDoan(0, 'one', 'một'), taoDoan(1, '  ', ''), taoDoan(2, 'three', 'ba')], GIONG, {
      cache,
      videoId: VIDEO_ID,
      model: MODEL,
      khach: { doc },
      ghiTep,
      log,
    })

    expect(doc).toHaveBeenCalledTimes(2)
    expect(doc).not.toHaveBeenCalledWith('', GIONG)
    expect(r.map((k) => k.i)).toEqual([0, 2])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('đoạn 1 trống cả hai ô'))
  })

  it('giữ đúng thứ tự doan trong kết quả bất kể thứ tự hoàn thành song song', async () => {
    const cache = taoFakeCache()
    const doc = vi.fn().mockImplementation(async (text: string) => {
      // Item 0's call resolves after item 1's, to prove ordering comes from input, not completion.
      await new Promise((r) => setTimeout(r, text === 'a' ? 20 : 5))
      return { du: new Uint8Array([text.charCodeAt(0)]), dinhDang: 'aac' }
    })
    const { ghiTep } = taoGhiTep()

    const r = await sinhTts([taoDoan(0, 'a', 'a'), taoDoan(1, 'b', 'b')], GIONG, {
      cache,
      videoId: VIDEO_ID,
      model: MODEL,
      khach: { doc },
      ghiTep,
      dongThoi: 5,
    })

    expect(r.map((x) => x.i)).toEqual([0, 1])
  })

  it('đồng thời không vượt quá dongThoi (mặc định 5)', async () => {
    const cache = taoFakeCache()
    let conHienTai = 0
    let maxConHienTai = 0
    const doc = vi.fn().mockImplementation(async () => {
      conHienTai++
      maxConHienTai = Math.max(maxConHienTai, conHienTai)
      await new Promise((r) => setTimeout(r, 5))
      conHienTai--
      return { du: new Uint8Array([0]), dinhDang: 'aac' }
    })
    const { ghiTep } = taoGhiTep()
    const doan = Array.from({ length: 12 }, (_, i) => taoDoan(i, `g${i}`, `v${i}`))

    await sinhTts(doan, GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep })

    expect(maxConHienTai).toBeLessThanOrEqual(5)
    expect(maxConHienTai).toBe(5)
    expect(doc).toHaveBeenCalledTimes(12)
  })

  it('dongThoi tuỳ chỉnh được tôn trọng', async () => {
    const cache = taoFakeCache()
    let conHienTai = 0
    let maxConHienTai = 0
    const doc = vi.fn().mockImplementation(async () => {
      conHienTai++
      maxConHienTai = Math.max(maxConHienTai, conHienTai)
      await new Promise((r) => setTimeout(r, 5))
      conHienTai--
      return { du: new Uint8Array([0]), dinhDang: 'aac' }
    })
    const { ghiTep } = taoGhiTep()
    const doan = Array.from({ length: 6 }, (_, i) => taoDoan(i, `g${i}`, `v${i}`))

    await sinhTts(doan, GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, dongThoi: 2 })

    expect(maxConHienTai).toBeLessThanOrEqual(2)
    expect(maxConHienTai).toBe(2)
  })

  it('lỗi 429 hai lần rồi thành công → backoff nguDe(2000), nguDe(5000)', async () => {
    const cache = taoFakeCache()
    const loi429 = Object.assign(new Error('Too Many Requests'), { status: 429 })
    const doc = vi.fn().mockRejectedValueOnce(loi429).mockRejectedValueOnce(loi429).mockResolvedValueOnce({ du: new Uint8Array([9]), dinhDang: 'aac' })
    const { ghiTep } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)

    const r = await sinhTts([taoDoan(0, 'g', 'v')], GIONG, {
      cache,
      videoId: VIDEO_ID,
      model: MODEL,
      khach: { doc },
      ghiTep,
      nguDe,
    })

    expect(doc).toHaveBeenCalledTimes(3)
    expect(nguDe.mock.calls).toEqual([[2000], [5000]])
    expect(r).toHaveLength(1)
  })

  it('lỗi 5xx liên tục 5 lần → hết attempt, backoff đúng 4 mốc, cả lô reject (N=1)', async () => {
    const cache = taoFakeCache()
    const loi503 = Object.assign(new Error('Service Unavailable'), { status: 503 })
    const doc = vi.fn().mockRejectedValue(loi503)
    const { ghiTep } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)

    // A single item that exhausts all retries still fails the whole batch — it just doesn't
    // need 2 more consecutive failures to short-circuit the remaining (non-existent) items.
    await expect(
      sinhTts([taoDoan(0, 'g0', 'v0')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, nguDe, log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI TTS quá tải sau 1 lần — thử lại sau' })
    expect(doc).toHaveBeenCalledTimes(5)
    expect(nguDe.mock.calls).toEqual([[2000], [5000], [10000], [30000]])
  })

  it('OpenAI hết credit (429 insufficient_quota) → dừng cả lô ngay, không retry, thông báo "hết credit" chứ không phải "lỗi 429"', async () => {
    const cache = taoFakeCache()
    const loi = Object.assign(new Error('429 You have no credits remaining'), { status: 429, code: 'insufficient_quota' })
    const doc = vi.fn().mockRejectedValue(loi)
    const { ghiTep } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)

    await expect(
      sinhTts([taoDoan(0, 'g0', 'v0'), taoDoan(1, 'g1', 'v1'), taoDoan(2, 'g2', 'v2')], GIONG, {
        cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, nguDe, log: vi.fn(), dongThoi: 1,
      }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI TTS hết credit — nạp thêm tiền hoặc chọn giọng local' })
    expect(doc).toHaveBeenCalledTimes(1)
    expect(nguDe).not.toHaveBeenCalled()
  })

  it('lỗi 4xx khác (400) → fail item ngay, không retry, thông báo nêu mã lỗi chứ không phải "quá tải", lỗi thô ra log', async () => {
    const cache = taoFakeCache()
    const loi400 = Object.assign(new Error('Bad Request'), { status: 400 })
    const doc = vi.fn().mockRejectedValue(loi400)
    const { ghiTep } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)
    const log = vi.fn()

    await expect(
      sinhTts([taoDoan(0, 'g0', 'v0')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, nguDe, log }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI TTS lỗi 400 — xem log worker' })
    expect(doc).toHaveBeenCalledTimes(1)
    expect(nguDe).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toMatch(/đoạn 0.*Bad Request/)
  })

  it('401/403 → thông báo khoá API, dừng NGAY: các item còn lại không được gọi, không đợi ngắt mạch', async () => {
    const cache = taoFakeCache()
    const loi401 = Object.assign(new Error('Incorrect API key provided: sk-abc…'), { status: 401 })
    const doc = vi.fn().mockRejectedValue(loi401)
    const { ghiTep } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)
    const log = vi.fn()
    const doan = Array.from({ length: 4 }, (_, i) => taoDoan(i, `g${i}`, `v${i}`))

    await expect(
      sinhTts(doan, GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, nguDe, dongThoi: 1, log }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY' })
    expect(doc).toHaveBeenCalledTimes(1)
    expect(nguDe).not.toHaveBeenCalled()

    const loi403 = Object.assign(new Error('Forbidden'), { status: 403 })
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc: vi.fn().mockRejectedValue(loi403) }, ghiTep, nguDe, log }),
    ).rejects.toMatchObject({ message: 'OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY' })
  })

  it('ghiTep ném ENOENT/EACCES hay lỗi ffmpeg (shortMessage) → "Không ghi được tệp âm", lỗi thô ra log', async () => {
    const cache = taoFakeCache()
    const doc = vi.fn().mockResolvedValue({ du: new Uint8Array([1]), dinhDang: 'aac' })
    const log = vi.fn()
    const THONG_BAO = 'Không ghi được tệp âm — xem log worker'

    const ghiTepEnoent = vi.fn().mockRejectedValue(Object.assign(new Error("ENOENT: no such file or directory, open '/cache/x'"), { code: 'ENOENT' }))
    await expect(
      sinhTts([taoDoan(0, 'g0', 'v0')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep: ghiTepEnoent, log }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: THONG_BAO })
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toContain('ENOENT')

    const ghiTepEacces = vi.fn().mockRejectedValue(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }))
    await expect(
      sinhTts([taoDoan(0, 'g0', 'v0')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep: ghiTepEacces, log }),
    ).rejects.toMatchObject({ message: THONG_BAO })

    const ghiTepFfmpeg = vi.fn().mockRejectedValue(Object.assign(new Error('ffmpeg exit 1: ffmpeg -y -i x\nInvalid data'), { shortMessage: 'ffmpeg exit 1: ffmpeg -y -i x', stderr: 'Invalid data' }))
    await expect(
      sinhTts([taoDoan(0, 'g0', 'v0')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep: ghiTepFfmpeg, log }),
    ).rejects.toMatchObject({ message: THONG_BAO })
  })

  it('hai dòng cùng text → khach.doc và ghiTep mỗi thứ MỘT lần, cả hai nhận cùng tep', async () => {
    const cache = taoFakeCache()
    const text = 'Okay.'
    const hash = hashTts(MODEL, GIONG, text)
    let dangChay = 0
    let maxDangChay = 0
    const doc = vi.fn().mockImplementation(async () => {
      dangChay++
      maxDangChay = Math.max(maxDangChay, dangChay)
      await new Promise((r) => setTimeout(r, 10))
      dangChay--
      return { du: new Uint8Array([7]), dinhDang: 'aac' }
    })
    const { ghiTep, goi } = taoGhiTep()

    const r = await sinhTts([taoDoan(0, 'Okay.', text), taoDoan(1, 'Okay.', text), taoDoan(2, 'Okay.', text)], GIONG, {
      cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, dongThoi: 5,
    })

    expect(doc).toHaveBeenCalledTimes(1)
    expect(maxDangChay).toBe(1)
    expect(goi).toHaveLength(1)
    expect(r).toEqual([
      { i: 0, tep: cache.duongTts(VIDEO_ID, hash) },
      { i: 1, tep: cache.duongTts(VIDEO_ID, hash) },
      { i: 2, tep: cache.duongTts(VIDEO_ID, hash) },
    ])
  })

  it('3 lần fail liên tiếp (5xx hết retry) → ngắt mạch, throw LoiTts "quá tải" với N đúng, file đã ghi trước đó vẫn còn', async () => {
    const cache = taoFakeCache()
    const loi503 = Object.assign(new Error('Service Unavailable'), { status: 503 })
    const { ghiTep, goi } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)

    // 6 items, sequential (dongThoi: 1): item0 succeeds (file written, resets streak), items
    // 1-3 exhaust their retries (3 consecutive failures) → abort before items 4-5 are ever attempted.
    const doc = vi.fn().mockImplementation(async (text: string) => {
      if (text === 'v0') return { du: new Uint8Array([0]), dinhDang: 'aac' }
      throw loi503
    })

    const doan = [
      taoDoan(0, 'g0', 'v0'),
      taoDoan(1, 'g1', 'v1'),
      taoDoan(2, 'g2', 'v2'),
      taoDoan(3, 'g3', 'v3'),
      taoDoan(4, 'g4', 'v4'),
      taoDoan(5, 'g5', 'v5'),
    ]

    await expect(
      sinhTts(doan, GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, nguDe, dongThoi: 1, log: vi.fn() }),
    ).rejects.toMatchObject({
      constructor: LoiTts,
      message: 'OpenAI TTS quá tải sau 3 lần — thử lại sau',
    })

    expect(doc).toHaveBeenCalledTimes(1 + 3 * 5) // item0 + items1-3 × 5 attempts, items4-5 never started
    expect(goi).toHaveLength(1) // only item0's file was written, and it's still there (never unlinked)
    expect(goi[0]?.[0]).toBe(cache.duongTts(VIDEO_ID, hashTts(MODEL, GIONG, 'v0')))
  })

  it('lỗi từ cache.coTts (không phải lỗi tạm thời) vẫn đi qua LoiTts, chờ các item đang chạy xong trước khi reject', async () => {
    // Item 0's coTts throws immediately (no delay); items 1-3 succeed via khach.doc but only
    // after a real delay — if the cache error escaped the failure path and short-circuited
    // Promise.all early (the bug), the rejection would race ahead of these still-settling calls.
    const hashLoi = hashTts(MODEL, GIONG, 'v0')
    const cache = taoFakeCacheLoiCoTts(hashLoi)
    const { ghiTep } = taoGhiTep()
    const nguDe = vi.fn().mockResolvedValue(undefined)

    let soDaGoi = 0
    let soDaXong = 0
    const doc = vi.fn().mockImplementation(async () => {
      soDaGoi++
      await new Promise((r) => setTimeout(r, 20))
      soDaXong++
      return { du: new Uint8Array([1]), dinhDang: 'aac' }
    })

    const doan = Array.from({ length: 4 }, (_, i) => taoDoan(i, `g${i}`, `v${i}`))

    await expect(
      sinhTts(doan, GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep, nguDe, dongThoi: 2, log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'Không ghi được tệp âm — xem log worker' })

    expect(soDaGoi).toBe(3) // items 1-3 all called khach.doc; item 0 failed before ever calling it
    expect(soDaXong).toBe(soDaGoi) // none were still in flight when sinhTts's rejection was observed
  })

  it('khach.doc trả wav → ghiTep nhận dinhDang "wav"', async () => {
    const cache = taoFakeCache()
    const doc = vi.fn().mockResolvedValue({ du: new Uint8Array([5]), dinhDang: 'wav' })
    const { ghiTep, goi } = taoGhiTep()
    await sinhTts([taoDoan(0, 'hi', 'chào')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc }, ghiTep })
    expect(goi).toHaveLength(1)
    expect(goi[0]?.[2]).toBe('wav')
  })

  it('lỗi status null nhưng có ma hợp lệ → "OpenAI TTS lỗi <ma>"', async () => {
    const cache = taoFakeCache()
    const loi = Object.assign(new Error('task failed'), { status: null, ma: 'ma_la' })
    const { ghiTep } = taoGhiTep()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: vi.fn(), log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI TTS lỗi ma_la — xem log worker' })
  })

  it('ma là text tự do (khoảng trắng / quá dài) → về "mạng", không lên trang', async () => {
    for (const ma of ['invalid sign here', 'x'.repeat(41), 'a<b>']) {
      const cache = taoFakeCache()
      const loi = Object.assign(new Error('task failed'), { status: null, ma })
      const { ghiTep } = taoGhiTep()
      await expect(
        sinhTts([taoDoan(0, 'g', 'v')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: vi.fn(), log: vi.fn() }),
      ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI TTS lỗi mạng — xem log worker' })
    }
  })

  it('log ghi cả `cause` của fetch failed (mã socket), trang vẫn chỉ thấy dòng cố định', async () => {
    const cache = taoFakeCache()
    const loi = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.example.test'), { code: 'ENOTFOUND' }) })
    const { ghiTep } = taoGhiTep()
    const log = vi.fn()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG, { cache, videoId: VIDEO_ID, model: MODEL, khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: vi.fn(), log }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'OpenAI TTS quá tải sau 1 lần — thử lại sau' })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('fetch failed (cause: ENOTFOUND getaddrinfo ENOTFOUND api.example.test)'))
  })
})
describe('sinhTts — giọng local', () => {
  const GIONG_LOCAL = 'local:minh-ab12'

  it('client luôn ném ECONNREFUSED → "TTS local không phản hồi — kiểm container vieneu"', async () => {
    const loi = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
    const { ghiTep } = taoGhiTep()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG_LOCAL, { cache: taoFakeCache(), videoId: VIDEO_ID, model: 'vieneu-v3-turbo', khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: async () => undefined, log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'TTS local không phản hồi — kiểm container vieneu' })
  })

  it('lỗi khác (HTTP 400) → "TTS local lỗi …", không lặp chữ TTS', async () => {
    const loi = Object.assign(new Error('boom'), { status: 400, ma: 'local_loi' })
    const { ghiTep } = taoGhiTep()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG_LOCAL, { cache: taoFakeCache(), videoId: VIDEO_ID, model: 'vieneu-v3-turbo', khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: async () => undefined, log: vi.fn() }),
    ).rejects.toThrow(/^TTS local lỗi .* — xem log worker$/)
  })

  it('503 kéo dài (quá tải) cũng ra dòng "không phản hồi", không nhắc OpenAI', async () => {
    const loi = Object.assign(new Error('engine down'), { status: 503, ma: 'local_loi' })
    const { ghiTep } = taoGhiTep()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG_LOCAL, { cache: taoFakeCache(), videoId: VIDEO_ID, model: 'vieneu-v3-turbo', khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: async () => undefined, log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'TTS local không phản hồi — kiểm container vieneu' })
  })

  it('ma local_giong_la → "Giọng local chưa nạp được"', async () => {
    const loi = Object.assign(new Error('unknown voice'), { status: 400, ma: 'local_giong_la' })
    const { ghiTep } = taoGhiTep()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG_LOCAL, { cache: taoFakeCache(), videoId: VIDEO_ID, model: 'vieneu-v3-turbo', khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: async () => undefined, log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'Giọng local chưa nạp được' })
  })

  it('401 → dòng từ chối khoá nói VIENEU_API_KEY, không nói OpenAI', async () => {
    const loi = Object.assign(new Error('bad key'), { status: 401, ma: 'local_loi' })
    const { ghiTep } = taoGhiTep()
    await expect(
      sinhTts([taoDoan(0, 'g', 'v')], GIONG_LOCAL, { cache: taoFakeCache(), videoId: VIDEO_ID, model: 'vieneu-v3-turbo', khach: { doc: vi.fn().mockRejectedValue(loi) }, ghiTep, nguDe: async () => undefined, log: vi.fn() }),
    ).rejects.toMatchObject({ constructor: LoiTts, message: 'TTS local từ chối khoá — kiểm tra VIENEU_API_KEY' })
  })

  it('giọng local chạy tối đa 4 doc cùng lúc (giọng khác: 5)', async () => {
    async function demDongThoi(giong: string, model: string): Promise<number> {
      let dang = 0
      let cao = 0
      const cho: (() => void)[] = []
      const doc = vi.fn(async () => {
        dang++
        cao = Math.max(cao, dang)
        await new Promise<void>((r) => cho.push(r))
        dang--
        return { du: new Uint8Array([1]), dinhDang: 'wav' as const }
      })
      const { ghiTep } = taoGhiTep()
      const doan = Array.from({ length: 10 }, (_, i) => taoDoan(i, `g${i}`, `v${i}`))
      const xong = sinhTts(doan, giong, { cache: taoFakeCache(), videoId: VIDEO_ID, model, khach: { doc }, ghiTep, log: vi.fn() })
      // Release one pending call at a time until all ten ran; the peak is read off `cao`.
      for (let thu = 0; thu < 10; thu++) {
        await vi.waitFor(() => expect(cho.length).toBeGreaterThan(thu))
        cho[thu]?.()
      }
      await xong
      return cao
    }

    expect(await demDongThoi(GIONG_LOCAL, 'vieneu-v3-turbo')).toBe(4)
    expect(await demDongThoi(GIONG, MODEL)).toBe(5)
  })
})

describe('taoKhachTtsTheoGiong', () => {
  it('giọng local → local.doc', async () => {
    const mk = (b: number): KhachTts => ({ doc: vi.fn(async () => ({ du: new Uint8Array([b]), dinhDang: 'wav' as const })) })
    const [openai, local] = [mk(1), mk(3)] as [KhachTts, KhachTts]
    const k = taoKhachTtsTheoGiong({ openai, local })

    await expect(k.doc('a', 'local:x-1234')).resolves.toEqual({ du: new Uint8Array([3]), dinhDang: 'wav' })
    expect(local.doc).toHaveBeenCalledWith('a', 'local:x-1234')
    expect(openai.doc).not.toHaveBeenCalled()
  })

  it('giọng OpenAI → openai.doc; cùng text/giong được chuyển tiếp', async () => {
    const openai: KhachTts = { doc: vi.fn(async () => ({ du: new Uint8Array([1]), dinhDang: 'aac' as const })) }
    const local: KhachTts = { doc: vi.fn() }
    const k = taoKhachTtsTheoGiong({ openai, local })

    await expect(k.doc('b', 'alloy')).resolves.toEqual({ du: new Uint8Array([1]), dinhDang: 'aac' })
    expect(openai.doc).toHaveBeenCalledWith('b', 'alloy')
  })
})
