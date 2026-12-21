import { request } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { taoKhoGiong, type KhoGiong } from '../giong/khoGiong.js'
import type { DongBoGiong } from '../giong/dongBoGiong.js'
import { taoMayChuClone } from './mayChu.js'

interface Moi {
  kho: KhoGiong
  dongBo: DongBoGiong & { napMot: ReturnType<typeof vi.fn>; dayLenNotion: ReturnType<typeof vi.fn> }
  fetchImpl: ReturnType<typeof vi.fn>
  thuMucTam: string
  thuMucGiong: string
}

let moi: Moi
let dong: (() => Promise<void>)[] = []

async function dung(cau: { thoiLuongMs?: number; napLoi?: string; napMang?: boolean; dayOk?: boolean; key?: string; giongHong?: string } = {}) {
  const goc = await mkdtemp(join(tmpdir(), 'clone-test-'))
  const thuMucTam = join(goc, 'tam')
  if (cau.giongHong !== undefined) {
    await mkdir(join(goc, 'giong'), { recursive: true })
    await writeFile(join(goc, 'giong', 'giong.json'), cau.giongHong)
  }
  const kho = taoKhoGiong({ thuMuc: join(goc, 'giong') })
  await kho.nap()
  let dayCuoi = { ok: true, loi: null as string | null, luc: '2026-10-21T00:00:00.000Z' }
  const dongBo = {
    napMot: vi.fn(async () => {
      if (cau.napMang === true) throw new TypeError('fetch failed')
      if (cau.napLoi !== undefined) throw new Error(cau.napLoi)
    }),
    napVaoVieneu: vi.fn(async () => undefined),
    layPreset: vi.fn(async () => []),
    dayLenNotion: vi.fn(async () => {
      if (cau.dayOk === false) {
        dayCuoi = { ok: false, loi: 'notion hỏng', luc: dayCuoi.luc }
        return { ok: false as const, loi: 'notion hỏng' }
      }
      return { ok: true as const }
    }),
    ketQuaDayCuoi: () => dayCuoi,
    batDau: () => () => undefined,
  } as unknown as Moi['dongBo']
  const fetchImpl = vi.fn(async () => new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'content-type': 'audio/wav' } }))
  const server = taoMayChuClone({
    kho,
    dongBo,
    url: 'http://vieneu:8000',
    key: cau.key ?? '',
    doThoiLuongMs: async () => cau.thoiLuongMs ?? 5000,
    thuMucTam,
    fetchImpl: fetchImpl as unknown as typeof fetch,
  })
  await new Promise<void>((xong) => server.listen(0, '127.0.0.1', xong))
  dong.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((xong) => server.close(() => xong()))
    await rm(goc, { recursive: true, force: true })
  })
  const port = (server.address() as AddressInfo).port
  moi = { kho, dongBo, fetchImpl, thuMucTam, thuMucGiong: join(goc, 'giong') }
  return { goi: (p: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${p}`, init), port }
}

function formClip(over: { ten?: string; tenTep?: string; byte?: number; denoise?: string } = {}): FormData {
  const f = new FormData()
  f.append('ten', over.ten ?? 'Giọng thử')
  if (over.denoise !== undefined) f.append('denoise', over.denoise)
  f.append('file', new Blob([new Uint8Array(over.byte ?? 1000)]), over.tenTep ?? 'clip.wav')
  return f
}

function trangThaiVoiHost(port: number, host: string, duong = '/api/giong'): Promise<number> {
  return new Promise((xong, loi) => {
    const req = request({ host: '127.0.0.1', port, path: duong, headers: { host } }, (res) => {
      res.resume()
      xong(res.statusCode ?? 0)
    })
    req.on('error', loi)
    req.end()
  })
}

const JSON_H = { 'content-type': 'application/json' }

beforeEach(() => {
  dong = []
})
afterEach(async () => {
  for (const d of dong) await d()
})

describe('taoMayChuClone', () => {
  it('tải clip hợp lệ: 201, nạp VieNeu rồi đẩy lên NotionRay', async () => {
    const { goi } = await dung()
    const res = await goi('/api/giong', { method: 'POST', body: formClip({ denoise: 'false' }) })
    expect(res.status).toBe(201)
    const than = (await res.json()) as { giong: { id: string; denoise: boolean }; dayCuoi: { ok: boolean } }
    expect(than.giong.id).toMatch(/^local:giong-thu-/)
    expect(than.giong.denoise).toBe(false)
    expect(than.dayCuoi.ok).toBe(true)
    expect(moi.dongBo.napMot).toHaveBeenCalledTimes(1)
    expect(moi.dongBo.dayLenNotion).toHaveBeenCalledTimes(1)
    expect(moi.kho.danhSach()).toHaveLength(1)
  })

  it('kho hỏng: GET trả lỗi, mọi thao tác ghi bị từ chối 409, tệp hỏng còn nguyên', async () => {
    const { goi } = await dung({ giongHong: '{ hỏng' })
    const ds = (await (await goi('/api/giong')).json()) as { giong: unknown[]; hong: string }
    expect(ds.hong).toContain('giong.json hỏng')
    expect(ds.giong).toEqual([])
    const thao = [
      goi('/api/giong', { method: 'POST', body: formClip() }),
      goi('/api/giong/local:a-1234', { method: 'PATCH', headers: JSON_H, body: '{"hien":false}' }),
      goi('/api/giong/local:a-1234', { method: 'DELETE' }),
      goi('/api/thu-tu', { method: 'PUT', headers: JSON_H, body: '{"ids":[]}' }),
      goi('/api/dong-bo', { method: 'POST' }),
    ]
    for (const r of await Promise.all(thao)) expect(r.status).toBe(409)
    expect(moi.dongBo.napMot).not.toHaveBeenCalled()
    expect(moi.dongBo.dayLenNotion).not.toHaveBeenCalled()
    expect(await readFile(join(moi.thuMucGiong, 'giong.json'), 'utf8')).toBe('{ hỏng')
    expect(await readdir(moi.thuMucGiong)).toEqual(['giong.json'])
  })

  it('kho lành: GET không có lỗi hong', async () => {
    const { goi } = await dung()
    expect(((await (await goi('/api/giong')).json()) as { hong: unknown }).hong).toBeNull()
  })

  it('thiếu denoise thì mặc định bật', async () => {
    const { goi } = await dung()
    const res = await goi('/api/giong', { method: 'POST', body: formClip() })
    expect(((await res.json()) as { giong: { denoise: boolean } }).giong.denoise).toBe(true)
  })

  it.each([
    [2000, /2,0 giây/],
    [9000, /9,0 giây/],
  ])('clip %i ms ngoài 3–8 giây: 400 kèm lý do', async (ms, re) => {
    const { goi } = await dung({ thoiLuongMs: ms })
    const res = await goi('/api/giong', { method: 'POST', body: formClip() })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { loi: string }).loi).toMatch(re)
    expect(moi.kho.danhSach()).toHaveLength(0)
  })

  it('biên 3000 và 8000 ms đều được nhận', async () => {
    for (const ms of [3000, 8000]) {
      const { goi } = await dung({ thoiLuongMs: ms })
      expect((await goi('/api/giong', { method: 'POST', body: formClip() })).status).toBe(201)
    }
  })

  it('đuôi .exe: 400', async () => {
    const { goi } = await dung()
    const res = await goi('/api/giong', { method: 'POST', body: formClip({ tenTep: 'a.exe' }) })
    expect(res.status).toBe(400)
    expect(moi.dongBo.napMot).not.toHaveBeenCalled()
  })

  it('thân 21 MB: 400', async () => {
    const { goi } = await dung()
    const res = await goi('/api/giong', { method: 'POST', body: formClip({ byte: 21 * 1024 * 1024 }) })
    expect(res.status).toBe(400)
    expect(moi.kho.danhSach()).toHaveLength(0)
  })

  it('Content-Length quá 20 MB bị từ chối mà không chờ thân', async () => {
    const { port } = await dung()
    const trangThai = await new Promise<number>((xong, loi) => {
      const req = request(
        { host: '127.0.0.1', port, path: '/api/giong', method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(50 * 1024 * 1024) } },
        (res) => {
          res.resume()
          xong(res.statusCode ?? 0)
        },
      )
      req.on('error', loi)
      req.write('--x\r\n')
    })
    expect(trangThai).toBe(400)
  })

  it('thân chunked không Content-Length vượt trần: 400 tới được client', async () => {
    const { port } = await dung()
    const trangThai = await new Promise<number>((xong, loi) => {
      const req = request({ host: '127.0.0.1', port, path: '/api/giong', method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x', 'transfer-encoding': 'chunked' } }, (res) => {
        res.resume()
        xong(res.statusCode ?? 0)
      })
      // The server cuts the connection after replying, so write errors are expected.
      req.on('error', (e) => (e as NodeJS.ErrnoException).code === 'ECONNRESET' || (e as NodeJS.ErrnoException).code === 'EPIPE' ? undefined : loi(e))
      const manh = Buffer.alloc(1024 * 1024, 97)
      let n = 0
      const ghi = (): void => {
        while (n < 40) {
          n++
          if (!req.write(manh)) {
            req.once('drain', ghi)
            return
          }
        }
        req.end()
      }
      ghi()
    })
    expect(trangThai).toBe(400)
    expect(moi.kho.danhSach()).toHaveLength(0)
  })

  it('Origin lạ trên POST: 403; Origin cùng nguồn và không Origin: được', async () => {
    const { goi, port } = await dung()
    const g = await moi.kho.themClone('A', '', new Uint8Array(4), '.wav')
    const thu = (h: Record<string, string>) => goi('/api/thu', { method: 'POST', headers: { ...JSON_H, ...h }, body: JSON.stringify({ id: g.id, text: 'a' }) })
    expect((await thu({ origin: 'http://evil.example.com' })).status).toBe(403)
    expect((await goi('/api/dong-bo', { method: 'POST', headers: { origin: 'https://evil.example.com' } })).status).toBe(403)
    expect((await thu({ 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect((await thu({ 'sec-fetch-site': 'same-site' })).status).toBe(403)
    expect((await thu({ origin: `http://127.0.0.1:${port}`, 'sec-fetch-site': 'same-origin' })).status).toBe(200)
    expect((await thu({ origin: `http://localhost:${port}` })).status).toBe(200)
    expect((await thu({})).status).toBe(200)
  })

  it('tải clip với Origin lạ: 403, không có giọng mới', async () => {
    const { goi } = await dung()
    const res = await goi('/api/giong', { method: 'POST', headers: { origin: 'http://evil.example.com' }, body: formClip() })
    expect(res.status).toBe(403)
    expect(moi.kho.danhSach()).toHaveLength(0)
  })

  it('/api/thu với text/plain: 415', async () => {
    const { goi } = await dung()
    const g = await moi.kho.themClone('A', '', new Uint8Array(4), '.wav')
    const res = await goi('/api/thu', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ id: g.id, text: 'a' }) })
    expect(res.status).toBe(415)
    expect(moi.fetchImpl).not.toHaveBeenCalled()
  })

  it('nạp VieNeu lỗi: 502 kèm lời VieNeu, kho không giữ giọng mới', async () => {
    const { goi } = await dung({ napLoi: 'clip quá ồn' })
    const res = await goi('/api/giong', { method: 'POST', body: formClip() })
    expect(res.status).toBe(502)
    expect(((await res.json()) as { loi: string }).loi).toBe('clip quá ồn')
    expect(moi.kho.danhSach()).toHaveLength(0)
    expect(moi.dongBo.dayLenNotion).not.toHaveBeenCalled()
  })

  it('lưu khi VieNeu tắt (fetch failed): 502 với câu "TTS local không phản hồi", kho không giữ giọng', async () => {
    const { goi } = await dung({ napMang: true })
    const res = await goi('/api/giong', { method: 'POST', body: formClip() })
    expect(res.status).toBe(502)
    expect(((await res.json()) as { loi: string }).loi).toBe('TTS local không phản hồi — kiểm container vieneu')
    expect(moi.kho.danhSach()).toHaveLength(0)
  })

  it('xoá tệp tạm sau khi đo, cả khi clip bị từ chối', async () => {
    const a = await dung()
    await a.goi('/api/giong', { method: 'POST', body: formClip() })
    expect(await readdir(moi.thuMucTam)).toEqual([])
    const b = await dung({ thoiLuongMs: 1000 })
    await b.goi('/api/giong', { method: 'POST', body: formClip() })
    expect(await readdir(moi.thuMucTam)).toEqual([])
  })

  it('đẩy NotionRay lỗi: phản hồi mang dayCuoi.ok === false', async () => {
    const { goi } = await dung({ dayOk: false })
    const res = await goi('/api/giong', { method: 'POST', body: formClip() })
    expect(res.status).toBe(201)
    expect(((await res.json()) as { dayCuoi: { ok: boolean } }).dayCuoi.ok).toBe(false)
  })

  it('PATCH hien gọi đẩy; id có dấu hai chấm được giải mã', async () => {
    const { goi } = await dung()
    const g = await moi.kho.themClone('Một', '', new Uint8Array(4), '.wav')
    const res = await goi(`/api/giong/${encodeURIComponent(g.id)}`, { method: 'PATCH', headers: JSON_H, body: JSON.stringify({ hien: false, ten: 'Hai' }) })
    expect(res.status).toBe(200)
    expect(moi.kho.tim(g.id)).toMatchObject({ hien: false, ten: 'Hai' })
    expect(moi.dongBo.dayLenNotion).toHaveBeenCalledTimes(1)
  })

  it('PATCH tên rỗng: 400; id lạ: 404; JSON hỏng: 400', async () => {
    const { goi } = await dung()
    const g = await moi.kho.themClone('Một', '', new Uint8Array(4), '.wav')
    const duong = `/api/giong/${encodeURIComponent(g.id)}`
    expect((await goi(duong, { method: 'PATCH', headers: JSON_H, body: JSON.stringify({ ten: '  ' }) })).status).toBe(400)
    expect((await goi('/api/giong/local%3Akhong-co', { method: 'PATCH', headers: JSON_H, body: '{}' })).status).toBe(404)
    expect((await goi(duong, { method: 'PATCH', headers: JSON_H, body: '{hỏng' })).status).toBe(400)
  })

  it('DELETE xoá giọng rồi đẩy; id lạ 404; preset không xoá được', async () => {
    const { goi } = await dung()
    const g = await moi.kho.themClone('Một', '', new Uint8Array(4), '.wav')
    await moi.kho.dongBoPreset(['Binh'])
    const preset = moi.kho.danhSach().find((x) => x.nguon === 'preset')!
    expect((await goi(`/api/giong/${encodeURIComponent(preset.id)}`, { method: 'DELETE' })).status).toBe(400)
    expect((await goi('/api/giong/local%3Akhong-co', { method: 'DELETE' })).status).toBe(404)
    const res = await goi(`/api/giong/${encodeURIComponent(g.id)}`, { method: 'DELETE' })
    expect(res.status).toBe(200)
    expect(moi.kho.tim(g.id)).toBeNull()
    expect(moi.dongBo.dayLenNotion).toHaveBeenCalledTimes(1)
  })

  it('PUT /api/thu-tu sắp xếp rồi đẩy', async () => {
    const { goi } = await dung()
    const a = await moi.kho.themClone('A', '', new Uint8Array(4), '.wav')
    const b = await moi.kho.themClone('B', '', new Uint8Array(4), '.wav')
    const res = await goi('/api/thu-tu', { method: 'PUT', headers: JSON_H, body: JSON.stringify({ ids: [b.id, a.id] }) })
    expect(res.status).toBe(200)
    expect(moi.kho.danhSach().map((g) => g.id)).toEqual([b.id, a.id])
    expect(moi.dongBo.dayLenNotion).toHaveBeenCalledTimes(1)
  })

  it('GET /api/giong trả danh sách và dayCuoi', async () => {
    const { goi } = await dung()
    await moi.kho.themClone('A', '', new Uint8Array(4), '.wav')
    const than = (await (await goi('/api/giong')).json()) as { giong: unknown[]; dayCuoi: { ok: boolean } }
    expect(than.giong).toHaveLength(1)
    expect(than.dayCuoi.ok).toBe(true)
  })

  it('POST /api/thu chuyển tiếp tới VieNeu và trả audio/wav', async () => {
    const { goi } = await dung({ key: 'khoa-bi-mat' })
    const g = await moi.kho.themClone('A', '', new Uint8Array(4), '.wav')
    const res = await goi('/api/thu', { method: 'POST', headers: JSON_H, body: JSON.stringify({ id: g.id, text: '  Xin chào  ' }) })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('audio/wav')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect((await res.arrayBuffer()).byteLength).toBe(4)
    const [url, init] = moi.fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://vieneu:8000/v1/audio/speech')
    expect(JSON.parse(init.body as string)).toEqual({ model: 'vieneu-v3-turbo', input: 'Xin chào', voice: g.tenVieneu, response_format: 'wav' })
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer khoa-bi-mat')
  })

  it('POST /api/thu: key rỗng không gửi Authorization; text rỗng hoặc dài 400; id lạ 404; VieNeu lỗi 502', async () => {
    const { goi } = await dung()
    const g = await moi.kho.themClone('A', '', new Uint8Array(4), '.wav')
    const thu = (b: unknown) => goi('/api/thu', { method: 'POST', headers: JSON_H, body: JSON.stringify(b) })
    expect((await thu({ id: g.id, text: 'a' })).status).toBe(200)
    expect((moi.fetchImpl.mock.calls[0] as [string, RequestInit])[1].headers).not.toHaveProperty('authorization')
    expect((await thu({ id: g.id, text: '   ' })).status).toBe(400)
    expect((await thu({ id: g.id, text: 'x'.repeat(301) })).status).toBe(400)
    expect((await thu({ id: 'local:la', text: 'a' })).status).toBe(404)
    moi.fetchImpl.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'giọng hỏng' } }), { status: 500 }))
    const loi = await thu({ id: g.id, text: 'a' })
    expect(loi.status).toBe(502)
    expect(((await loi.json()) as { loi: string }).loi).toBe('giọng hỏng')
  })

  it('POST /api/dong-bo chạy đẩy và trả kết quả', async () => {
    const { goi } = await dung({ dayOk: false })
    const res = await goi('/api/dong-bo', { method: 'POST' })
    expect(((await res.json()) as { ok: boolean }).ok).toBe(false)
    expect(moi.dongBo.dayLenNotion).toHaveBeenCalledTimes(1)
  })

  it('GET / phục vụ trang HTML với nosniff', async () => {
    const { goi } = await dung()
    const res = await goi('/')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await res.text()).toContain('Nghe thử')
  })

  it('đường dẫn lạ: 404 JSON', async () => {
    const { goi } = await dung()
    const res = await goi('/khong-co')
    expect(res.status).toBe(404)
    expect(((await res.json()) as { loi: string }).loi).toBeTruthy()
  })

  it('Host lạ: 403 (chống DNS rebinding); localhost:<cổng> được nhận', async () => {
    const { port } = await dung()
    expect(await trangThaiVoiHost(port, 'evil.example.com')).toBe(403)
    expect(await trangThaiVoiHost(port, `localhost:${port}`)).toBe(200)
  })
})
