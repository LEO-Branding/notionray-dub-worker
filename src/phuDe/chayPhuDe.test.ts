import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { Cache } from '../cache/tepCache.js'
import { LoiDich, PHIEN_BAN_PROMPT } from '../dich/openai.js'
import type { AgentTask } from '../khach.js'
import type { DoanTho, KetQuaPhuDe } from './ytdlp.js'
import { chayPhuDe } from './chayPhuDe.js'

const VIDEO_ID = 'dQw4w9WgXcQ'

function taoTask(duLieu: Record<string, unknown> | null): AgentTask {
  return {
    id: 't1',
    loai: 'phu_de',
    pageId: 'p1',
    prompt: '',
    duLieu,
    trangThai: 'cho',
    loi: null,
    createdAt: '2026-09-19T00:00:00.000Z',
  }
}

const batKy = (u: unknown): u is unknown => u !== undefined

// In-memory stand-in for tepCache.ts's Cache — same contract as the real one: a stored value
// that fails `kiem` is dropped and reads as null. duongTts/coTts are unused by chayPhuDe but
// must exist to satisfy the interface.
function taoFakeCache(): Cache {
  const kho = new Map<string, unknown>()
  return {
    async docJson<T>(videoId: string, ten: 'captions' | 'translation', kiem: (u: unknown) => u is T): Promise<T | null> {
      const v = kho.get(`${videoId}/${ten}`)
      if (v === undefined) return null
      if (kiem(v)) return v
      kho.delete(`${videoId}/${ten}`)
      return null
    },
    async ghiJson(videoId: string, ten: 'captions' | 'translation', v: unknown): Promise<void> {
      kho.set(`${videoId}/${ten}`, v)
    },
    duongTts(): string {
      throw new Error('không dùng trong test này')
    },
    async coTts(): Promise<boolean> {
      throw new Error('không dùng trong test này')
    },
  }
}

const RAW: DoanTho[] = [
  { text: 'Hello world.', startMs: 0, durMs: 1000 },
  { text: 'Bye now.', startMs: 2000, durMs: 1000 },
]
const VIET = ['Xin chào thế giới.', 'Tạm biệt.']
const MARKDOWN_MONG_DOI =
  '## Phụ đề\n\n| Thời gian | Gốc | Tiếng Việt |\n| --- | --- | --- |\n' +
  '| 00:00.0–00:01.0 | Hello world. | Xin chào thế giới. |\n' +
  '| 00:02.0–00:03.0 | Bye now. | Tạm biệt. |\n'

function hash(goc: string[], model = '', phienBanPrompt: number | null = PHIEN_BAN_PROMPT): string {
  const khoa = phienBanPrompt === null ? { model, goc } : { model, goc, phienBanPrompt }
  return createHash('sha256').update(JSON.stringify(khoa), 'utf8').digest('hex')
}

// RAW's merged rows: [0, 1000) then [2000, 3000). Row 0's frame runs to row 1's start (2000 ms →
// floor(9) syllables); the last row's is its own duration (1000 ms → floor(4.5) = 4).
const TOI_DA = [9, 4]

describe('chayPhuDe', () => {
  it('videoId thiếu hoặc sai dạng → thongBao', async () => {
    const d = { cache: taoFakeCache(), layPhuDe: vi.fn(), dich: vi.fn(), log: vi.fn() }
    await expect(chayPhuDe(taoTask(null), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    await expect(chayPhuDe(taoTask({}), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    await expect(chayPhuDe(taoTask({ videoId: 'quangan' }), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    await expect(chayPhuDe(taoTask({ videoId: 123 }), d)).resolves.toEqual({ thongBao: 'Task thiếu videoId' })
    expect(d.layPhuDe).not.toHaveBeenCalled()
  })

  it('happy path: lấy phụ đề mới, dịch mới, sinh đúng markdown và ghi cả hai cache', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu: [] }))
    const dich = vi.fn(async (cau: string[]) => {
      expect(cau).toEqual(['Hello world.', 'Bye now.'])
      return VIET
    })
    const log = vi.fn()

    const r = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe, dich, log })

    expect(r).toEqual({ markdown: MARKDOWN_MONG_DOI })
    expect(layPhuDe).toHaveBeenCalledTimes(1)
    expect(layPhuDe).toHaveBeenCalledWith(VIDEO_ID)
    expect(dich).toHaveBeenCalledTimes(1)
    expect(dich).toHaveBeenCalledWith(['Hello world.', 'Bye now.'], { toiDa: TOI_DA })
    await expect(cache.docJson(VIDEO_ID, 'captions', batKy)).resolves.toEqual({ doan: RAW, nguon: 'thu_cong', tu: [] })
    await expect(cache.docJson(VIDEO_ID, 'translation', batKy)).resolves.toEqual({
      hashGoc: hash(['Hello world.', 'Bye now.']),
      viet: VIET,
    })
  })

  it('lần chạy thứ hai: cache phụ đề + cache dịch đều trúng, layPhuDe/dich không bị gọi lại', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'tu_dong', tu: [] }))
    const dich = vi.fn(async () => VIET)
    const log = vi.fn()
    const d = { cache, layPhuDe, dich, log }

    const r1 = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)
    const r2 = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)

    expect(r2).toEqual(r1)
    expect(layPhuDe).toHaveBeenCalledTimes(1)
    expect(dich).toHaveBeenCalledTimes(1)
  })

  it('cache dịch có hashGoc lệch (goc đổi) → gọi dich lại và ghi đè cache', async () => {
    const cache = taoFakeCache()
    await cache.ghiJson(VIDEO_ID, 'captions', { doan: RAW, nguon: 'thu_cong' })
    await cache.ghiJson(VIDEO_ID, 'translation', { hashGoc: 'cu-khong-khop', viet: ['bản dịch cũ 1', 'bản dịch cũ 2'] })
    const layPhuDe = vi.fn()
    const dich = vi.fn(async () => VIET)
    const log = vi.fn()

    const r = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe, dich, log })

    expect(r).toEqual({ markdown: MARKDOWN_MONG_DOI })
    expect(layPhuDe).not.toHaveBeenCalled()
    expect(dich).toHaveBeenCalledTimes(1)
    expect(dich).toHaveBeenCalledWith(['Hello world.', 'Bye now.'], { toiDa: TOI_DA })
    await expect(cache.docJson(VIDEO_ID, 'translation', batKy)).resolves.toEqual({
      hashGoc: hash(['Hello world.', 'Bye now.']),
      viet: VIET,
    })
  })

  it('cache captions/translation là JSON hợp lệ nhưng sai shape → coi như không có, lấy lại rồi ghi đè', async () => {
    const cache = taoFakeCache()
    await cache.ghiJson(VIDEO_ID, 'captions', {})
    await cache.ghiJson(VIDEO_ID, 'translation', { hashGoc: hash(['Hello world.', 'Bye now.']), viet: null })
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu: [] }))
    const dich = vi.fn(async () => VIET)
    const log = vi.fn()

    const r = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe, dich, log })

    expect(r).toEqual({ markdown: MARKDOWN_MONG_DOI })
    expect(layPhuDe).toHaveBeenCalledTimes(1)
    expect(dich).toHaveBeenCalledTimes(1)
    await expect(cache.docJson(VIDEO_ID, 'captions', batKy)).resolves.toEqual({ doan: RAW, nguon: 'thu_cong', tu: [] })
  })

  it('đổi chatModel → hashGoc khác → dịch lại dù goc không đổi', async () => {
    const cache = taoFakeCache()
    await cache.ghiJson(VIDEO_ID, 'captions', { doan: RAW, nguon: 'thu_cong' })
    await cache.ghiJson(VIDEO_ID, 'translation', { hashGoc: hash(['Hello world.', 'Bye now.'], 'gpt-cu'), viet: ['cũ 1', 'cũ 2'] })
    const dich = vi.fn(async () => VIET)

    const r = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe: vi.fn(), dich, log: vi.fn(), chatModel: 'gpt-moi' })

    expect(r).toEqual({ markdown: MARKDOWN_MONG_DOI })
    expect(dich).toHaveBeenCalledTimes(1)
    await expect(cache.docJson(VIDEO_ID, 'translation', batKy)).resolves.toEqual({ hashGoc: hash(['Hello world.', 'Bye now.'], 'gpt-moi'), viet: VIET })
  })

  it('locNhieu lọc hết → danh sách rỗng sau khi lọc → thongBao video không có phụ đề', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({
      doan: [{ text: '[Music]', startMs: 0, durMs: 1000 }],
      nguon: 'tu_dong',
      tu: [],
    }))
    const dich = vi.fn()
    const log = vi.fn()

    const r = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe, dich, log })

    expect(r).toEqual({ thongBao: 'Video không có phụ đề' })
    expect(dich).not.toHaveBeenCalled()
  })

  it('layPhuDe trả khong_co_phu_de → thongBao tương ứng', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ loi: 'khong_co_phu_de' }))
    const d = { cache, layPhuDe, dich: vi.fn(), log: vi.fn() }

    await expect(chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)).resolves.toEqual({
      thongBao: 'Video không có phụ đề',
    })
  })

  it('layPhuDe trả lỗi ytdlp → thongBao kèm chiTiet và gợi ý kiểm tra cookie', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ loi: 'ytdlp', chiTiet: 'ERROR: video unavailable' }))
    const d = { cache, layPhuDe, dich: vi.fn(), log: vi.fn() }

    await expect(chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)).resolves.toEqual({
      thongBao: 'Không lấy được phụ đề: ERROR: video unavailable — kiểm tra cookie YouTube trên PC',
    })
  })

  it('dich ném LoiDich → thongBao là message của lỗi', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu: [] }))
    const dich = vi.fn(async () => {
      throw new LoiDich('OpenAI quá tải sau 3 lần — thử lại sau')
    })
    const d = { cache, layPhuDe, dich, log: vi.fn() }

    await expect(chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)).resolves.toEqual({
      thongBao: 'OpenAI quá tải sau 3 lần — thử lại sau',
    })
  })

  it('LoiDich có cause → cause thô ra log, thongBao vẫn là message cố định', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu: [] }))
    const goc = Object.assign(new Error('Incorrect API key provided'), { status: 401 })
    const dich = vi.fn(async () => {
      throw new LoiDich('OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY', { cause: goc })
    })
    const log = vi.fn()
    const d = { cache, layPhuDe, dich, log }

    await expect(chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)).resolves.toEqual({
      thongBao: 'OpenAI từ chối khoá API — kiểm tra OPENAI_API_KEY',
    })
    expect(log.mock.calls.some(([s]) => typeof s === 'string' && s.includes('Incorrect API key provided'))).toBe(true)
  })

  it('dich trả về khác số dòng với goc → thongBao lệch số dòng', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu: [] }))
    const dich = vi.fn(async () => ['chỉ một dòng'])
    const d = { cache, layPhuDe, dich, log: vi.fn() }

    await expect(chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)).resolves.toEqual({
      thongBao: 'Dịch lệch số dòng — thử lại sau',
    })
  })

  it('lỗi không phải LoiDich từ dich → ném ra ngoài, không bị nuốt', async () => {
    const cache = taoFakeCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu: [] }))
    const loiLa = new Error('mạng đứt')
    const dich = vi.fn(async () => {
      throw loiLa
    })
    const d = { cache, layPhuDe, dich, log: vi.fn() }

    await expect(chayPhuDe(taoTask({ videoId: VIDEO_ID }), d)).rejects.toBe(loiLa)
  })

  it('tiêu đề video từ yt-dlp → truyền cho dich và lưu trong cache phụ đề; lần sau đọc lại từ cache', async () => {
    const cache = taoFakeCache()
    const tu = [{ text: 'Hello', startMs: 0, endMs: 400 }]
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: RAW, nguon: 'thu_cong', tu, tieuDe: 'How to Cook Rice' }))
    const dich = vi.fn(async () => VIET)

    await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe, dich, log: vi.fn() })

    expect(dich).toHaveBeenCalledWith(['Hello world.', 'Bye now.'], { toiDa: TOI_DA, tieuDe: 'How to Cook Rice' })
    await expect(cache.docJson(VIDEO_ID, 'captions', batKy)).resolves.toEqual({ doan: RAW, nguon: 'thu_cong', tu, tieuDe: 'How to Cook Rice' })

    // A new chat model forces a re-translation from the cached captions: the title comes from the cache.
    await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe, dich, log: vi.fn(), chatModel: 'khac' })
    expect(layPhuDe).toHaveBeenCalledTimes(1)
    expect(dich).toHaveBeenLastCalledWith(['Hello world.', 'Bye now.'], { toiDa: TOI_DA, tieuDe: 'How to Cook Rice' })
  })

  it('cache dịch từ prompt cũ (hashGoc không có PHIEN_BAN_PROMPT) → không dùng lại, dịch lại', async () => {
    const cache = taoFakeCache()
    await cache.ghiJson(VIDEO_ID, 'captions', { doan: RAW, nguon: 'thu_cong' })
    await cache.ghiJson(VIDEO_ID, 'translation', { hashGoc: hash(['Hello world.', 'Bye now.'], '', null), viet: ['cũ 1', 'cũ 2'] })
    const dich = vi.fn(async () => VIET)

    const r = await chayPhuDe(taoTask({ videoId: VIDEO_ID }), { cache, layPhuDe: vi.fn(), dich, log: vi.fn() })

    expect(r).toEqual({ markdown: MARKDOWN_MONG_DOI })
    expect(dich).toHaveBeenCalledTimes(1)
  })
})
