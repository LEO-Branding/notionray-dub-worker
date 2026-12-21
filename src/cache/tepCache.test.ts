import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hashTts, taoCache } from './tepCache.js'

// Real 11-char YouTube video id shape — the guard rejects anything else.
const VIDEO_ID = 'dQw4w9WgXcQ'
const HASH = 'a'.repeat(64)
const batKy = (u: unknown): u is unknown => u !== undefined
const coXin = (u: unknown): u is { xin: string } => typeof u === 'object' && u !== null && typeof (u as { xin?: unknown }).xin === 'string'

let goc: string

beforeEach(async () => {
  goc = await mkdtemp(join(tmpdir(), 'dub-worker-cache-'))
})

afterEach(async () => {
  await rm(goc, { recursive: true, force: true })
})

describe('taoCache — docJson/ghiJson', () => {
  it('ghi rồi đọc lại JSON → cùng giá trị (tự tạo thư mục con)', async () => {
    const cache = taoCache(goc)
    const v = { xin: 'chao', so: 1 }
    await cache.ghiJson(VIDEO_ID, 'captions', v)
    await expect(cache.docJson(VIDEO_ID, 'captions', coXin)).resolves.toEqual(v)
  })

  it('file chưa tồn tại → null, không ném lỗi', async () => {
    const cache = taoCache(goc)
    await expect(cache.docJson(VIDEO_ID, 'translation', batKy)).resolves.toBeNull()
  })

  it('JSON hợp lệ nhưng sai shape → null và file bị xoá (không trả về mãi mãi)', async () => {
    const cache = taoCache(goc)
    const duong = join(goc, VIDEO_ID, 'captions.json')
    await mkdir(join(goc, VIDEO_ID), { recursive: true })
    await writeFile(duong, '{}', 'utf8')

    await expect(cache.docJson(VIDEO_ID, 'captions', coXin)).resolves.toBeNull()
    await expect(readFile(duong, 'utf8')).rejects.toThrow()
  })

  it('JSON hỏng → null và file bị xoá để lần sau ghi sạch', async () => {
    const cache = taoCache(goc)
    const duong = join(goc, VIDEO_ID, 'captions.json')
    await mkdir(join(goc, VIDEO_ID), { recursive: true })
    await writeFile(duong, '{ khong phai json', 'utf8')

    await expect(cache.docJson(VIDEO_ID, 'captions', batKy)).resolves.toBeNull()
    await expect(readFile(duong, 'utf8')).rejects.toThrow()
  })

  it('ghiJson ghi nguyên tử: không để lại file .tmp sau khi xong', async () => {
    const cache = taoCache(goc)
    await cache.ghiJson(VIDEO_ID, 'translation', { a: 1 })
    const ten = await readdir(join(goc, VIDEO_ID))
    expect(ten.sort()).toEqual(['translation.json'])
  })
})

describe('taoCache — tts', () => {
  it('duongTts trả đúng đường dẫn <goc>/<videoId>/tts/<hash>.m4a', () => {
    const cache = taoCache(goc)
    expect(cache.duongTts(VIDEO_ID, HASH)).toBe(join(goc, VIDEO_ID, 'tts', `${HASH}.m4a`))
  })

  it('coTts: false khi chưa có file, true sau khi file được tạo', async () => {
    const cache = taoCache(goc)
    await expect(cache.coTts(VIDEO_ID, HASH)).resolves.toBe(false)

    const duong = cache.duongTts(VIDEO_ID, HASH)
    await mkdir(join(goc, VIDEO_ID, 'tts'), { recursive: true })
    await writeFile(duong, Buffer.from([0]))

    await expect(cache.coTts(VIDEO_ID, HASH)).resolves.toBe(true)
  })

  it('coTts: file 0 byte không phải là hit (phải tạo lại)', async () => {
    const cache = taoCache(goc)
    const duong = cache.duongTts(VIDEO_ID, HASH)
    await mkdir(join(goc, VIDEO_ID, 'tts'), { recursive: true })
    await writeFile(duong, Buffer.alloc(0))
    await expect(cache.coTts(VIDEO_ID, HASH)).resolves.toBe(false)
  })
})

describe('taoCache — guard đường dẫn', () => {
  it('videoId sai khuôn (không phải 11 ký tự an toàn) → ném lỗi', async () => {
    const cache = taoCache(goc)
    await expect(cache.docJson('../evil', 'captions', batKy)).rejects.toThrow()
    expect(() => cache.duongTts('abc', HASH)).toThrow()
  })

  it('hash sai khuôn (không phải 64 hex thường) → ném lỗi', () => {
    const cache = taoCache(goc)
    expect(() => cache.duongTts(VIDEO_ID, 'not-a-hash')).toThrow()
    expect(() => cache.duongTts(VIDEO_ID, HASH.toUpperCase())).toThrow()
  })
})

describe('hashTts', () => {
  it('ổn định: cùng đầu vào → cùng hash', () => {
    expect(hashTts('tts-1', 'alloy', 'xin chào')).toBe(hashTts('tts-1', 'alloy', 'xin chào'))
  })

  it('khác giọng → khác hash', () => {
    expect(hashTts('tts-1', 'alloy', 'xin chào')).not.toBe(hashTts('tts-1', 'nova', 'xin chào'))
  })

  it('khác model hoặc khác text → khác hash', () => {
    expect(hashTts('tts-1', 'alloy', 'xin chào')).not.toBe(hashTts('tts-2', 'alloy', 'xin chào'))
    expect(hashTts('tts-1', 'alloy', 'xin chào')).not.toBe(hashTts('tts-1', 'alloy', 'tạm biệt'))
  })

  it('trả về chuỗi hex sha256 (64 ký tự thường)', () => {
    expect(hashTts('tts-1', 'alloy', 'x')).toMatch(/^[0-9a-f]{64}$/)
  })
})
