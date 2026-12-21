import { describe, expect, it, vi } from 'vitest'
import type { Cache } from '../cache/tepCache.js'
import { laCaptionsCache, layTuChoLongTieng } from './khoPhuDe.js'
import type { KetQuaPhuDe } from './ytdlp.js'

const VIDEO_ID = 'dQw4w9WgXcQ'
const TU = [{ text: 'Hi', startMs: 0, endMs: 400 }]

function taoCache(dau?: unknown): Cache & { kho: Map<string, unknown> } {
  const kho = new Map<string, unknown>()
  if (dau !== undefined) kho.set('captions', dau)
  return {
    kho,
    async docJson<T>(_v: string, ten: 'captions' | 'translation', kiem: (u: unknown) => u is T): Promise<T | null> {
      const v = kho.get(ten)
      return v !== undefined && kiem(v) ? v : null
    },
    async ghiJson(_v: string, ten: 'captions' | 'translation', v: unknown): Promise<void> {
      kho.set(ten, v)
    },
    duongTts: () => '',
    coTts: async () => false,
  }
}

const DOAN = [{ text: 'Hi', startMs: 0, durMs: 1000 }]

describe('laCaptionsCache', () => {
  it('entry cũ không có tu/tieuDe vẫn hợp lệ (đọc là "chưa có word timing")', () => {
    expect(laCaptionsCache({ doan: DOAN, nguon: 'thu_cong' })).toBe(true)
  })

  it('có tu + tieuDe đúng dạng → hợp lệ', () => {
    expect(laCaptionsCache({ doan: DOAN, nguon: 'tu_dong', tu: [{ text: 'Hi', startMs: 0, endMs: 400 }], tieuDe: 'T' })).toBe(true)
  })

  it('tu hoặc tieuDe sai dạng → không hợp lệ (cache xoá và lấy lại)', () => {
    expect(laCaptionsCache({ doan: DOAN, nguon: 'thu_cong', tu: [{ text: 'Hi', startMs: 0 }] })).toBe(false)
    expect(laCaptionsCache({ doan: DOAN, nguon: 'thu_cong', tu: 'x' })).toBe(false)
    expect(laCaptionsCache({ doan: DOAN, nguon: 'thu_cong', tieuDe: 5 })).toBe(false)
  })

  // chonNeo measures pauses between neighbours, so a corrupt list would place clauses wrong; it
  // must read as a cache miss (deleted and re-fetched) instead.
  it('tu không hữu hạn, endMs < startMs, hoặc không tăng dần theo startMs → không hợp lệ', () => {
    const voiTu = (tu: unknown): unknown => ({ doan: DOAN, nguon: 'thu_cong', tu })
    expect(laCaptionsCache(voiTu([{ text: 'a', startMs: Number.NaN, endMs: 1 }]))).toBe(false)
    expect(laCaptionsCache(voiTu([{ text: 'a', startMs: 0, endMs: Number.POSITIVE_INFINITY }]))).toBe(false)
    expect(laCaptionsCache(voiTu([{ text: 'a', startMs: 500, endMs: 100 }]))).toBe(false)
    expect(laCaptionsCache(voiTu([{ text: 'a', startMs: 500, endMs: 600 }, { text: 'b', startMs: 100, endMs: 200 }]))).toBe(false)
    expect(laCaptionsCache(voiTu([{ text: 'a', startMs: 100, endMs: 100 }, { text: 'b', startMs: 100, endMs: 200 }]))).toBe(true)
  })
})

describe('layTuChoLongTieng', () => {
  it('cache đã có tu → trả về, không chạy yt-dlp', async () => {
    const layPhuDe = vi.fn()
    const r = await layTuChoLongTieng(VIDEO_ID, { cache: taoCache({ doan: DOAN, nguon: 'thu_cong', tu: TU }), layPhuDe, log: vi.fn() })
    expect(r).toEqual(TU)
    expect(layPhuDe).not.toHaveBeenCalled()
  })

  it('cache cũ không có tu → lấy lại MỘT lần, chỉ bổ sung tu/tieuDe, giữ nguyên doan đã sinh bảng', async () => {
    const cache = taoCache({ doan: DOAN, nguon: 'thu_cong' })
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: [{ text: 'khác', startMs: 5, durMs: 5 }], nguon: 'tu_dong', tu: TU, tieuDe: 'T' }))
    expect(await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log: vi.fn() })).toEqual(TU)
    expect(cache.kho.get('captions')).toEqual({ doan: DOAN, nguon: 'thu_cong', tu: TU, tieuDe: 'T' })
    expect(layPhuDe).toHaveBeenCalledTimes(1)
  })

  it('lấy lại ra tu rỗng → vẫn lưu, lần sau không lấy lại nữa', async () => {
    const cache = taoCache({ doan: DOAN, nguon: 'thu_cong' })
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: DOAN, nguon: 'thu_cong', tu: [] }))
    await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log: vi.fn() })
    expect(await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log: vi.fn() })).toEqual([])
    expect(layPhuDe).toHaveBeenCalledTimes(1)
  })

  it('không có cache → lấy mới và ghi cả entry', async () => {
    const cache = taoCache()
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ doan: DOAN, nguon: 'tu_dong', tu: TU }))
    expect(await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log: vi.fn() })).toEqual(TU)
    expect(cache.kho.get('captions')).toEqual({ doan: DOAN, nguon: 'tu_dong', tu: TU })
  })

  it('yt-dlp lỗi hoặc ném → null + một dòng log, không ném, không ghi cache', async () => {
    for (const layPhuDe of [
      vi.fn(async (): Promise<KetQuaPhuDe> => ({ loi: 'ytdlp', chiTiet: 'HTTP Error 429' })),
      vi.fn(async (): Promise<KetQuaPhuDe> => {
        throw new Error('spawn yt-dlp ENOENT')
      }),
    ]) {
      const cache = taoCache({ doan: DOAN, nguon: 'thu_cong' })
      const log = vi.fn()
      expect(await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log })).toBeNull()
      expect(log).toHaveBeenCalledWith(expect.stringContaining('đọc cả dòng'))
      expect(cache.kho.get('captions')).toEqual({ doan: DOAN, nguon: 'thu_cong' })
    }
  })

  it('video không còn phụ đề (khong_co_phu_de) → lưu tu: [] để lần sau không chạy yt-dlp nữa; lỗi tạm (ytdlp) thì không lưu', async () => {
    const cache = taoCache({ doan: DOAN, nguon: 'thu_cong' })
    const layPhuDe = vi.fn(async (): Promise<KetQuaPhuDe> => ({ loi: 'khong_co_phu_de' }))
    expect(await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log: vi.fn() })).toBeNull()
    expect(cache.kho.get('captions')).toEqual({ doan: DOAN, nguon: 'thu_cong', tu: [] })
    expect(await layTuChoLongTieng(VIDEO_ID, { cache, layPhuDe, log: vi.fn() })).toEqual([])
    expect(layPhuDe).toHaveBeenCalledTimes(1)
  })
})
