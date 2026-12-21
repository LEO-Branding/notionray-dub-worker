import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { docBangCuoi } from './bang.js'
import { hashTts } from './cache/tepCache.js'
import { docCauHinh, type CauHinh } from './cauHinh.js'
import type { KhachChat } from './dich/openai.js'
import { taoUngDung } from './index.js'
import type { AgentTask, Khach } from './khach.js'
import type { ChayLenhTho, KetQuaLenh } from './lenh.js'
import type { KhachTts } from './longTieng/tts.js'

const VIDEO_ID = 'dQw4w9WgXcQ'
const FENCE = ['```youtube', JSON.stringify({ videoId: VIDEO_ID }), '```'].join('\n')

function taoTask(loai: string, duLieu: Record<string, unknown>): AgentTask {
  return { id: 't1', loai, pageId: 'p1', prompt: '', duLieu, trangThai: 'cho', loi: null, createdAt: '2026-09-20T00:00:00.000Z' }
}

const OK: KetQuaLenh = { stdout: '', stderr: '', exitCode: 0 }
// The loudnorm measuring pass prints its report on stderr and writes no file.
const DO_GIA: KetQuaLenh = { stdout: '', stderr: '{\n"input_i" : "-25.00",\n"input_tp" : "-10.00"\n}', exitCode: 0 }
const LA_LUOT_DO = (args: readonly string[]): boolean => args.some((x) => x.includes('print_format=json'))

// Stands in for yt-dlp / ffprobe / ffmpeg with just enough filesystem behaviour for the real
// modules to proceed: yt-dlp drops a json3 next to `-o`, ffprobe reports 1.0 s, ffmpeg creates
// its output (one byte — the size checks only need a stat, but a 0-byte sprite is a failure). Concat list contents are captured
// at call time because the temp dir is gone by the time the task returns.
function taoChayLenhGia(dauVaoSprite: string[][]): ChayLenhTho {
  return vi.fn(async (cmd: string, args: readonly string[]): Promise<KetQuaLenh> => {
    if (cmd === 'yt-dlp') {
      if (args.includes('--write-subs')) {
        const thuMuc = dirname(args[args.indexOf('-o') + 1] as string)
        const events = [
          { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hello there.' }] },
          { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: 'Goodbye now.' }] },
        ]
        await writeFile(join(thuMuc, `${VIDEO_ID}.en.json3`), JSON.stringify({ events }), 'utf8')
      }
      return OK
    }
    if (cmd === 'ffprobe') return { ...OK, stdout: '1.0\n' }
    if (cmd === 'ffmpeg') {
      if (LA_LUOT_DO(args)) return DO_GIA
      if (/sprite-\d+\.m4a$/.test(args.at(-1) as string)) dauVaoSprite.push(args.filter((_, k) => args[k - 1] === '-i'))
      await writeFile(args[args.length - 1] as string, new Uint8Array([0]))
      return OK
    }
    throw new Error(`lệnh không mong đợi: ${cmd}`)
  })
}

const khachChat: KhachChat = {
  ten: 'OpenAI',
  bienKhoa: 'OPENAI_API_KEY',
  async taoJson(_system, user) {
    const { cau } = JSON.parse(user) as { cau: { i: number; en: string }[] }
    return JSON.stringify({ dich: cau.map((c) => ({ i: c.i, vi: `vi:${c.en}` })) })
  },
}

const khachTtsOpenai: KhachTts = { doc: vi.fn(async () => ({ du: new Uint8Array([1, 2, 3]), dinhDang: 'aac' as const })) }

const khachTtsLocal: KhachTts = { doc: vi.fn(async () => ({ du: new Uint8Array([6, 7]), dinhDang: 'wav' as const })) }
const coGiongLocal = (id: string): boolean => id === 'local:lan-ab12'

function taoKhachGia(): Khach {
  const bang = [
    '| Thời gian | Gốc | Tiếng Việt |',
    '| --- | --- | --- |',
    '| 00:00.0–00:01.0 | Hello there. | Xin chào. |',
    '| 00:01.0–00:02.0 | Goodbye now. | Tạm biệt. |',
  ].join('\n')
  return {
    layTasksCho: vi.fn(),
    nhan: vi.fn(),
    xong: vi.fn(),
    loi: vi.fn(),
    docTrang: vi.fn(async () => ({ markdown: `${FENCE}\n\n## Phụ đề\n\n${bang}\n` })),
    taiFile: vi.fn(async () => ({ id: 'f1', url: '/api/files/f1' })),
    dayGiongLocal: vi.fn(),
    tienDo: vi.fn(async () => 'ok' as const),
  }
}

let cacheDir: string
let thuMucTamGoc: string

beforeAll(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'dub-worker-cache-'))
  thuMucTamGoc = await mkdtemp(join(tmpdir(), 'dub-worker-tmp-'))
})

afterAll(async () => {
  await rm(cacheDir, { recursive: true, force: true })
  await rm(thuMucTamGoc, { recursive: true, force: true })
})

// Goes through docCauHinh with a RELATIVE CACHE_DIR on purpose: the absolute-path assertions
// below are only meaningful if the resolve step in cauHinh.ts is what produced them.
function taoCauHinh(): CauHinh {
  const c = docCauHinh({ NOTION_URL: 'https://x', NOTION_KEY: 'nk', OPENAI_API_KEY: 'sk', CACHE_DIR: relative(process.cwd(), cacheDir) })
  expect(c.cacheDir).toBe(cacheDir)
  return c
}

describe('taoUngDung — wiring smoke test', () => {
  it('phu_de: yt-dlp fake → cache → dịch fake → bảng markdown đọc lại được, temp dir dọn sạch', async () => {
    const dong: string[] = []
    const ungDung = taoUngDung(taoCauHinh(), {
      khach: taoKhachGia(),
      khachChat,
      khachTtsOpenai, khachTtsLocal, coGiongLocal,
      chayLenh: taoChayLenhGia([]),
      log: (s) => dong.push(s),
      thuMucTamGoc,
    })

    const ketQua = await ungDung.chay(taoTask('phu_de', { videoId: VIDEO_ID }))

    expect(ketQua).toHaveProperty('markdown')
    const markdown = (ketQua as { markdown: string }).markdown
    expect(markdown.startsWith('## Phụ đề')).toBe(true)
    const doan = docBangCuoi(`${FENCE}\n\n${markdown}`, VIDEO_ID)
    expect(doan).not.toBeNull()
    expect(doan!.length).toBeGreaterThanOrEqual(1)
    expect(doan![0]!.viet).toBe('vi:Hello there.')
    expect(dong.some((s) => s.startsWith('[tien] phu_de'))).toBe(true)
    await expect(readdir(thuMucTamGoc)).resolves.toEqual([])
    await expect(readFile(join(cacheDir, VIDEO_ID, 'captions.json'), 'utf8')).resolves.toContain('Hello there.')
  })

  it('long_tieng: tts dir được tạo, input ghép sprite chỉ là đường tuyệt đối, manifest đúng URL và offset nguyên', async () => {
    const dong: string[] = []
    const dauVaoSprite: string[][] = []
    const chayLenh = taoChayLenhGia(dauVaoSprite)
    const ungDung = taoUngDung(taoCauHinh(), {
      khach: taoKhachGia(),
      khachChat,
      khachTtsOpenai, khachTtsLocal, coGiongLocal,
      chayLenh,
      log: (s) => dong.push(s),
      thuMucTamGoc,
    })

    const ketQua = await ungDung.chay(taoTask('long_tieng', { videoId: VIDEO_ID, giong: 'alloy' }))

    expect(ketQua).toHaveProperty('markdown')
    const markdown = (ketQua as { markdown: string }).markdown

    // A1: <cache>/<id>/tts/ exists and holds the remuxed clips, no .tmp leftovers.
    const tepTts = await readdir(join(cacheDir, VIDEO_ID, 'tts'))
    expect(tepTts.length).toBeGreaterThanOrEqual(1)
    expect(tepTts.every((f) => f.endsWith('.m4a') && !f.includes('.tmp.'))).toBe(true)

    // A2: every sprite input is absolute and points into the cache dir.
    expect(dauVaoSprite.length).toBeGreaterThanOrEqual(1)
    for (const dauVao of dauVaoSprite) {
      expect(dauVao.length).toBeGreaterThanOrEqual(1)
      for (const tep of dauVao) {
        expect(isAbsolute(tep)).toBe(true)
        expect(tep.startsWith(cacheDir)).toBe(true)
      }
    }

    // Manifest contract.
    const m = /```dubtrack\n([\s\S]*?)\n```/.exec(markdown)
    expect(m).not.toBeNull()
    const manifest = JSON.parse(m![1]!) as { files: { url: string }[]; segments: { offset: number }[] }
    expect(manifest.files[0]!.url).toBe('/api/files/f1')
    expect(manifest.segments.length).toBe(2)
    expect(manifest.segments.every((s) => Number.isInteger(s.offset))).toBe(true)

    // The remux and the speed-up both went through the injected runner, not a real ffmpeg.
    const lenhFfmpeg = (chayLenh as ReturnType<typeof vi.fn>).mock.calls.filter(([cmd]) => cmd === 'ffmpeg').map(([, args]) => args as string[])
    expect(lenhFfmpeg.some((a) => a.includes('copy'))).toBe(true)
    expect(lenhFfmpeg.some((a) => a.some((x) => x.startsWith('atempo=')))).toBe(true)

    // Pipeline v2 wiring: the cleanup pass runs through the same runner and lands in the cache;
    // the word timings (cached by the phu_de test above) reach the clause split; the manifest is phienBan 3.
    expect(lenhFfmpeg.some((a) => a.some((x) => x.includes('silenceremove') && x.includes('loudnorm')))).toBe(true)
    expect(tepTts.some((f) => f.endsWith('-s3.m4a'))).toBe(true)
    expect(dong).toContain('mệnh đề: 0/2 dòng tách, 2 đoạn tts')
    const v2 = JSON.parse(m![1]!) as { phienBan: number; segments: { tocDoVideo: number }[] }
    expect(v2.phienBan).toBe(3)
    expect(v2.segments.every((s) => s.tocDoVideo >= 0.75 && s.tocDoVideo <= 1)).toBe(true)

    expect(dong.some((s) => s.startsWith('[tien] long_tieng'))).toBe(true)
    await expect(readdir(thuMucTamGoc)).resolves.toEqual([])
  })

  it('long_tieng giọng không còn hỗ trợ: thongBao ngừng hỗ trợ, không client TTS nào được gọi, không ffmpeg', async () => {
    const chayLenh: ChayLenhTho = vi.fn(async (cmd: string): Promise<KetQuaLenh> => {
      throw new Error(`lệnh không mong đợi: ${cmd}`)
    })
    const openai: KhachTts = { doc: vi.fn() }
    const local: KhachTts = { doc: vi.fn() }
    const ungDung = taoUngDung(taoCauHinh(), { khach: taoKhachGia(), khachChat, khachTtsOpenai: openai, khachTtsLocal: local, coGiongLocal, chayLenh, log: vi.fn(), thuMucTamGoc })

    const ketQua = await ungDung.chay(taoTask('long_tieng', { videoId: VIDEO_ID, giong: 'giong-khong-ho-tro' }))

    expect(ketQua).toEqual({ thongBao: 'Giọng không hợp lệ hoặc đã ngừng hỗ trợ — chọn giọng OpenAI hoặc giọng local' })
    expect(openai.doc).not.toHaveBeenCalled()
    expect(local.doc).not.toHaveBeenCalled()
    expect(chayLenh).not.toHaveBeenCalled()
  })

  it('long_tieng giọng local: chỉ khachTtsLocal được gọi, cache hash theo model "vieneu-v3-turbo", giọng thiếu trong kho → thongBao', async () => {
    const dong: string[] = []
    const chayLenh: ChayLenhTho = vi.fn(async (cmd: string, args: readonly string[]): Promise<KetQuaLenh> => {
      if (cmd === 'ffprobe') return { stdout: '1.0\n', stderr: '', exitCode: 0 }
      if (cmd === 'ffmpeg') {
        if (LA_LUOT_DO(args)) return DO_GIA
        await writeFile(args[args.length - 1] as string, new Uint8Array([0]))
        return OK
      }
      throw new Error(`lệnh không mong đợi: ${cmd}`)
    })
    const cacheRieng = await mkdtemp(join(tmpdir(), 'dub-worker-cache-local-'))
    const cauHinh = docCauHinh({ NOTION_URL: 'https://x', NOTION_KEY: 'nk', OPENAI_API_KEY: 'sk', CACHE_DIR: cacheRieng })
    const openai: KhachTts = { doc: vi.fn() }
    const local: KhachTts = { doc: vi.fn(async () => ({ du: new Uint8Array([6, 7]), dinhDang: 'wav' as const })) }
    const ungDung = taoUngDung(cauHinh, { khach: taoKhachGia(), khachChat, khachTtsOpenai: openai, khachTtsLocal: local, coGiongLocal, chayLenh, log: (s) => dong.push(s), thuMucTamGoc })

    const ketQua = await ungDung.chay(taoTask('long_tieng', { videoId: VIDEO_ID, giong: 'local:lan-ab12' }))

    expect(ketQua).toHaveProperty('markdown')
    expect(openai.doc).not.toHaveBeenCalled()
    expect(local.doc).toHaveBeenCalledTimes(2)
    expect(local.doc).toHaveBeenCalledWith('Xin chào.', 'local:lan-ab12')
    const tepTts = await readdir(join(cacheRieng, VIDEO_ID, 'tts'))
    expect(tepTts).toContain(`${hashTts('vieneu-v3-turbo', 'local:lan-ab12', 'Xin chào.')}.m4a`)

    await expect(ungDung.chay(taoTask('long_tieng', { videoId: VIDEO_ID, giong: 'local:da-xoa-zz99' }))).resolves.toEqual({
      thongBao: 'Giọng local không có trong kho',
    })
    expect(local.doc).toHaveBeenCalledTimes(2)
    await rm(cacheRieng, { recursive: true, force: true })
  })

  it('phu_de với cookies: yt-dlp nhận BẢN SAO trong thư mục tạm, jar gốc không bị ghi đè, bản sao dọn cùng thư mục', async () => {
    const thuMucCookies = await mkdtemp(join(tmpdir(), 'dub-worker-cookies-'))
    const cookiesGoc = join(thuMucCookies, 'youtube.txt')
    await writeFile(cookiesGoc, '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tA\tB\n', 'utf8')
    try {
      const duongDaNhan: string[] = []
      const chayLenh: ChayLenhTho = vi.fn(async (cmd: string, args: readonly string[]): Promise<KetQuaLenh> => {
        if (cmd !== 'yt-dlp') throw new Error(`lệnh không mong đợi: ${cmd}`)
        const cookies = args[args.indexOf('--cookies') + 1] as string
        duongDaNhan.push(cookies)
        expect(await readFile(cookies, 'utf8')).toContain('.youtube.com')
        // yt-dlp re-saves the jar on close — the copy must absorb that write.
        await writeFile(cookies, '# rewritten by yt-dlp\n', 'utf8')
        const thuMuc = dirname(args[args.indexOf('-o') + 1] as string)
        await writeFile(join(thuMuc, `${VIDEO_ID}.en.json3`), JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi.' }] }] }), 'utf8')
        return OK
      })
      const cacheRieng = await mkdtemp(join(tmpdir(), 'dub-worker-cache2-'))
      const cauHinh = docCauHinh({ NOTION_URL: 'https://x', NOTION_KEY: 'nk', OPENAI_API_KEY: 'sk', CACHE_DIR: cacheRieng, YT_COOKIES_PATH: cookiesGoc })
      const ungDung = taoUngDung(cauHinh, { khach: taoKhachGia(), khachChat, khachTtsOpenai, khachTtsLocal, coGiongLocal, chayLenh, log: vi.fn(), thuMucTamGoc })

      const ketQua = await ungDung.chay(taoTask('phu_de', { videoId: VIDEO_ID }))

      expect(ketQua).toHaveProperty('markdown')
      expect(duongDaNhan).toHaveLength(1)
      expect(duongDaNhan[0]!.startsWith(thuMucTamGoc)).toBe(true)
      expect(duongDaNhan[0]).not.toBe(cookiesGoc)
      await expect(readFile(cookiesGoc, 'utf8')).resolves.toContain('.youtube.com')
      await expect(readdir(thuMucTamGoc)).resolves.toEqual([])
      await rm(cacheRieng, { recursive: true, force: true })
    } finally {
      await rm(thuMucCookies, { recursive: true, force: true })
    }
  })

  it('phu_de với cookies path trỏ tới file đã biến mất → chạy không cookie (argv không có --cookies), log một dòng', async () => {
    const cookiesMat = join(tmpdir(), `dub-worker-cookies-mat-${process.pid}.txt`)
    const argvList: string[][] = []
    const chayLenh: ChayLenhTho = vi.fn(async (cmd: string, args: readonly string[]): Promise<KetQuaLenh> => {
      if (cmd !== 'yt-dlp') throw new Error(`lệnh không mong đợi: ${cmd}`)
      argvList.push([...args])
      const thuMuc = dirname(args[args.indexOf('-o') + 1] as string)
      await writeFile(join(thuMuc, `${VIDEO_ID}.en.json3`), JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hi.' }] }] }), 'utf8')
      return OK
    })
    const cacheRieng = await mkdtemp(join(tmpdir(), 'dub-worker-cache3-'))
    const cauHinh = docCauHinh({ NOTION_URL: 'https://x', NOTION_KEY: 'nk', OPENAI_API_KEY: 'sk', CACHE_DIR: cacheRieng, YT_COOKIES_PATH: cookiesMat })
    const dong: string[] = []
    const ungDung = taoUngDung(cauHinh, { khach: taoKhachGia(), khachChat, khachTtsOpenai, khachTtsLocal, coGiongLocal, chayLenh, log: (s) => dong.push(s), thuMucTamGoc })

    const ketQua = await ungDung.chay(taoTask('phu_de', { videoId: VIDEO_ID }))

    expect(ketQua).toHaveProperty('markdown')
    expect(argvList).toHaveLength(1)
    expect(argvList[0]).not.toContain('--cookies')
    expect(dong).toContain('cookies không còn — chạy không cookie')
    await expect(readdir(thuMucTamGoc)).resolves.toEqual([])
    await rm(cacheRieng, { recursive: true, force: true })
  })

  it('mkdtemp thất bại (thư mục tạm gốc không tồn tại) → ném lỗi ra ngoài, không đụng handler và không sinh rác', async () => {
    const khach = taoKhachGia()
    const chayLenh = taoChayLenhGia([])
    const ungDung = taoUngDung(taoCauHinh(), {
      khach,
      khachChat,
      khachTtsOpenai, khachTtsLocal, coGiongLocal,
      chayLenh,
      log: vi.fn(),
      thuMucTamGoc: join(thuMucTamGoc, 'khong-ton-tai'),
    })
    await expect(ungDung.chay(taoTask('phu_de', { videoId: VIDEO_ID }))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(ungDung.chay(taoTask('long_tieng', { videoId: VIDEO_ID, giong: 'alloy' }))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(chayLenh).not.toHaveBeenCalled()
    expect(khach.docTrang).not.toHaveBeenCalled()
    await expect(readdir(thuMucTamGoc)).resolves.toEqual([])
  })

  it('loai không có handler → ném lỗi', async () => {
    const ungDung = taoUngDung(taoCauHinh(), {
      khach: taoKhachGia(),
      khachChat,
      khachTtsOpenai, khachTtsLocal, coGiongLocal,
      chayLenh: taoChayLenhGia([]),
      log: vi.fn(),
      thuMucTamGoc,
    })
    await expect(ungDung.chay(taoTask('viet_bai', {}))).rejects.toThrow(/viet_bai/)
  })
})
