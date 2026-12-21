import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { DongBoGiong } from '../giong/dongBoGiong.js'
import type { KhoGiong } from '../giong/khoGiong.js'
import { MODEL_VIENEU } from '../longTieng/ttsLocal.js'
import { docFormData, docJson, LoiYeuCau, TRAN_BYTE } from './thanYeuCau.js'

export interface TaoMayChuCloneTuyChon {
  kho: KhoGiong
  dongBo: DongBoGiong
  url: string
  key: string
  doThoiLuongMs: (tep: string) => Promise<number>
  thuMucTam: string
  fetchImpl?: typeof fetch
}

const DUOI_CHO_PHEP = ['.wav', '.mp3', '.flac', '.ogg', '.m4a']
const CLIP_TOI_THIEU_MS = 3000
const CLIP_TOI_DA_MS = 8000
const TEXT_TOI_DA = 300
const TIMEOUT_THU_MS = 120_000
const KHONG_CO = 'Giọng local không có trong kho'
const VIENEU_KHONG_PHAN_HOI = 'TTS local không phản hồi — kiểm container vieneu'

const TRANG_HTML = new URL('./trang.html', import.meta.url)

function guiJson(res: ServerResponse, ma: number, du: unknown): void {
  res.writeHead(ma, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(du))
}

// The page has no login; the Host check is what stops a site in the owner's browser from
// reaching it through a DNS name it controls that resolves to 127.0.0.1.
function hostHopLe(req: IncomingMessage): boolean {
  const cong = req.socket.localPort
  const host = (req.headers.host ?? '').toLowerCase()
  return host === `127.0.0.1:${cong}` || host === `localhost:${cong}`
}

// Browsers attach Origin to cross-origin POSTs and Sec-Fetch-Site to every request; curl sends
// neither, which is why absence is allowed.
function nguonHopLe(req: IncomingMessage): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true
  const cong = req.socket.localPort
  const nguon = req.headers.origin
  if (nguon !== undefined && nguon.toLowerCase() !== `http://127.0.0.1:${cong}` && nguon.toLowerCase() !== `http://localhost:${cong}`) return false
  const site = req.headers['sec-fetch-site']
  return site === undefined || site === 'same-origin' || site === 'none'
}

// A bare `fetch failed` / timeout means the sidecar never answered; the owner needs the container hint.
function loiKhongPhanHoi(err: unknown): boolean {
  return err instanceof TypeError || (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
}

function loiVieneu(text: string, ma: number): string {
  try {
    const m = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message
    if (typeof m === 'string' && m !== '') return m
  } catch {
    // Not JSON: use the raw body below.
  }
  return `VieNeu HTTP ${ma}${text === '' ? '' : `: ${text.slice(0, 200)}`}`
}

// Store validation throws plain Errors with the Vietnamese copy; anything else (disk) is a 500.
async function voiKho<T>(viec: () => Promise<T>): Promise<T> {
  try {
    return await viec()
  } catch (err) {
    if (err instanceof Error && err.message === KHONG_CO) throw new LoiYeuCau(err.message, 404)
    if (err instanceof Error && (err as NodeJS.ErrnoException).code === undefined) throw new LoiYeuCau(err.message, 400)
    throw err
  }
}

export function taoMayChuClone(o: TaoMayChuCloneTuyChon): Server {
  const fetchImpl = o.fetchImpl ?? fetch
  const { kho, dongBo } = o

  function giongCoSan(id: string) {
    const g = kho.tim(id)
    if (g === null) throw new LoiYeuCau(KHONG_CO, 404)
    return g
  }

  async function dayRoiTraLoi(res: ServerResponse, ma: number, du: Record<string, unknown>): Promise<void> {
    await dongBo.dayLenNotion()
    guiJson(res, ma, { ...du, dayCuoi: dongBo.ketQuaDayCuoi() })
  }

  async function taiClone(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = await docFormData(req)
    const file = form.get('file')
    if (!(file instanceof File)) throw new LoiYeuCau('Thiếu tệp clip', 400)
    if (file.size > TRAN_BYTE) throw new LoiYeuCau(`Clip quá lớn (tối đa ${TRAN_BYTE / 1024 / 1024} MB)`, 400)
    const duoi = extname(file.name).toLowerCase()
    if (!DUOI_CHO_PHEP.includes(duoi)) throw new LoiYeuCau(`Định dạng clip không hỗ trợ (chọn ${DUOI_CHO_PHEP.join(' ')})`, 400)
    const ten = form.get('ten')
    const moTa = form.get('moTa')
    const denoise = form.get('denoise') !== 'false'
    const du = new Uint8Array(await file.arrayBuffer())

    await mkdir(o.thuMucTam, { recursive: true })
    const tepTam = join(o.thuMucTam, `clone-${randomUUID()}${duoi}`)
    let ms: number
    try {
      await writeFile(tepTam, du)
      ms = await o.doThoiLuongMs(tepTam).catch(() => {
        throw new LoiYeuCau('Không đọc được thời lượng clip — kiểm tệp âm thanh', 400)
      })
    } finally {
      await rm(tepTam, { force: true })
    }
    if (ms < CLIP_TOI_THIEU_MS || ms > CLIP_TOI_DA_MS) {
      throw new LoiYeuCau(`Clip dài ${(ms / 1000).toFixed(1).replace('.', ',')} giây — cần từ 3 đến 8 giây`, 400)
    }

    const giong = await voiKho(() => kho.themClone(typeof ten === 'string' ? ten : '', typeof moTa === 'string' ? moTa : '', du, duoi, denoise))
    try {
      await dongBo.napMot(giong)
    } catch (err) {
      // Without VieNeu's acceptance the voice cannot speak, so it must not linger in the store.
      await kho.xoa(giong.id).catch((e: unknown) => {
        console.error(`${new Date().toISOString()} trang clone: không gỡ được giọng ${giong.id} sau khi nạp lỗi: ${e instanceof Error ? e.message : String(e)}`)
      })
      throw new LoiYeuCau(loiKhongPhanHoi(err) ? VIENEU_KHONG_PHAN_HOI : err instanceof Error ? err.message : String(err), 502)
    }
    await dayRoiTraLoi(res, 201, { giong })
  }

  async function suaGiong(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
    giongCoSan(id)
    const b = await docJson(req)
    const thay: { ten?: string; moTa?: string; hien?: boolean } = {}
    if (b.ten !== undefined) thay.ten = String(b.ten)
    if (b.moTa !== undefined) thay.moTa = String(b.moTa)
    if (b.hien !== undefined) {
      if (typeof b.hien !== 'boolean') throw new LoiYeuCau('Trường hien phải là true hoặc false', 400)
      thay.hien = b.hien
    }
    const giong = await voiKho(() => kho.sua(id, thay))
    await dayRoiTraLoi(res, 200, { giong })
  }

  async function xoaGiong(res: ServerResponse, id: string): Promise<void> {
    if (giongCoSan(id).nguon === 'preset') throw new LoiYeuCau('Giọng có sẵn không xoá được — hãy ẩn nó', 400)
    await voiKho(() => kho.xoa(id))
    await dayRoiTraLoi(res, 200, {})
  }

  async function sapXep(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { ids } = await docJson(req)
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) throw new LoiYeuCau('ids phải là mảng mã giọng', 400)
    await voiKho(() => kho.sapXep(ids as string[]))
    await dayRoiTraLoi(res, 200, {})
  }

  async function nghe(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const b = await docJson(req)
    const text = typeof b.text === 'string' ? b.text.trim() : ''
    if (text.length < 1 || text.length > TEXT_TOI_DA) throw new LoiYeuCau(`Câu nghe thử phải dài 1–${TEXT_TOI_DA} ký tự`, 400)
    const ten = typeof b.id === 'string' ? kho.tenVieneu(b.id) : null
    if (ten === null) throw new LoiYeuCau(KHONG_CO, 404)
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (o.key !== '') headers.authorization = `Bearer ${o.key}`
    let tra: Response
    try {
      tra = await fetchImpl(`${o.url}/v1/audio/speech`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: MODEL_VIENEU, input: text, voice: ten, response_format: 'wav' }),
        signal: AbortSignal.timeout(TIMEOUT_THU_MS),
      })
    } catch {
      throw new LoiYeuCau(VIENEU_KHONG_PHAN_HOI, 502)
    }
    if (!tra.ok) throw new LoiYeuCau(loiVieneu(await tra.text(), tra.status), 502)
    res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' })
    res.end(Buffer.from(await tra.arrayBuffer()))
  }

  async function xuLy(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const duong = new URL(req.url ?? '/', 'http://x').pathname
    const m = req.method ?? 'GET'

    if (m === 'GET' && duong === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(await readFile(TRANG_HTML))
      return
    }
    if (m === 'GET' && duong === '/api/giong') return guiJson(res, 200, { giong: kho.danhSach(), dayCuoi: dongBo.ketQuaDayCuoi(), hong: kho.hong() })
    const hong = kho.hong()
    if (m !== 'GET' && hong !== null) throw new LoiYeuCau(`Kho giọng hỏng, từ chối thay đổi: ${hong}`, 409)
    if (m === 'POST' && duong === '/api/giong') return await taiClone(req, res)
    if (m === 'PUT' && duong === '/api/thu-tu') return await sapXep(req, res)
    if (m === 'POST' && duong === '/api/thu') return await nghe(req, res)
    if (m === 'POST' && duong === '/api/dong-bo') {
      const kq = await dongBo.dayLenNotion()
      return guiJson(res, 200, { ...kq, dayCuoi: dongBo.ketQuaDayCuoi() })
    }
    const khop = /^\/api\/giong\/([^/]+)$/.exec(duong)
    if (khop !== null && (m === 'PATCH' || m === 'DELETE')) {
      let id: string
      try {
        id = decodeURIComponent(khop[1] as string)
      } catch {
        throw new LoiYeuCau('Mã giọng không hợp lệ', 400)
      }
      return m === 'PATCH' ? await suaGiong(req, res, id) : await xoaGiong(res, id)
    }
    throw new LoiYeuCau('Không tìm thấy', 404)
  }

  return createServer((req, res) => {
    res.setHeader('x-content-type-options', 'nosniff')
    if (!hostHopLe(req) || !nguonHopLe(req)) {
      guiJson(res, 403, { loi: 'Yêu cầu không được phép' })
      return
    }
    xuLy(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (err instanceof LoiYeuCau) {
        // An unread body (oversize upload) keeps being discarded after the reply and is cut after a
        // short grace: closing the socket at once resets it and the client never sees the status.
        if (!req.readableEnded) {
          res.once('finish', () => {
            req.resume()
            setTimeout(() => req.destroy(), 2000).unref()
          })
        }
        guiJson(res, err.trangThai, { loi: err.message })
        return
      }
      console.error(`${new Date().toISOString()} trang clone lỗi: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
      guiJson(res, 500, { loi: 'Lỗi nội bộ của trang clone' })
    })
  })
}
