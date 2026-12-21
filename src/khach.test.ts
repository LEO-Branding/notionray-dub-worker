import { describe, expect, it, vi } from 'vitest'
import { LoiKhach, taoKhach, type AgentTask } from './khach.js'

function resJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const day = { notionUrl: 'https://x', notionKey: 'nk:abc' }

describe('khach', () => {
  it('gửi Authorization: Bearer trên mọi lệnh gọi', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resJson(200, { tasks: [] }))
    const khach = taoKhach({ ...day, fetchImpl })
    await khach.layTasksCho()
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit
    expect(init.headers).toMatchObject({ Authorization: 'Bearer nk:abc' })
  })

  it('layTasksCho: GET đúng URL, trả mảng tasks', async () => {
    const task: AgentTask = { id: '1', loai: 'phu_de', pageId: 'p1', prompt: '', duLieu: null, trangThai: 'cho', loi: null, createdAt: '2026-01-01' }
    const fetchImpl = vi.fn().mockResolvedValue(resJson(200, { tasks: [task] }))
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.layTasksCho()).resolves.toEqual([task])
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/tasks?trangThai=cho')
    expect(init.method).toBe('GET')
  })

  it('nhan: 409 → da_nhan, 404 → throws not_found, 200 → ok, gọi đúng URL/method', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(409, { error: 'da_nhan' }))
      .mockResolvedValueOnce(resJson(404, { error: 'not_found' }))
      .mockResolvedValueOnce(resJson(200, {}))
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.nhan('t1')).resolves.toBe('da_nhan')
    await expect(khach.nhan('t1')).rejects.toMatchObject({ status: 404, ma: 'not_found' })
    await expect(khach.nhan('t1')).resolves.toBe('ok')
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/tasks/t1/nhan')
    expect(init.method).toBe('POST')
  })

  it('xong: 409 → sai_trang_thai, 404 → trang_da_xoa, 413 → throws payload_too_large, 200 → ok, gửi đúng URL/method/body', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(409, { error: 'sai_trang_thai' }))
      .mockResolvedValueOnce(resJson(404, { error: 'not_found' }))
      .mockResolvedValueOnce(resJson(413, { error: 'payload_too_large' }))
      .mockResolvedValueOnce(resJson(200, {}))
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.xong('t1', 'md')).resolves.toBe('sai_trang_thai')
    await expect(khach.xong('t1', 'md')).resolves.toBe('trang_da_xoa')
    await expect(khach.xong('t1', 'md')).rejects.toMatchObject({ status: 413, ma: 'payload_too_large' })
    await expect(khach.xong('t1', 'md')).resolves.toBe('ok')
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/tasks/t1/xong')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ markdown: 'md' })
  })

  it('loi: 409 coi như đã đóng (resolve), 200 → resolve, 400 → throw, gửi đúng URL/method/body', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(409, { error: 'sai_trang_thai' }))
      .mockResolvedValueOnce(resJson(200, {}))
      .mockResolvedValueOnce(resJson(400, { error: 'x' }))
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.loi('t1', 'lỗi')).resolves.toBeUndefined()
    await expect(khach.loi('t1', 'lỗi')).resolves.toBeUndefined()
    await expect(khach.loi('t1', 'lỗi')).rejects.toMatchObject({ status: 400, ma: 'x' })
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/tasks/t1/loi')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ thongBao: 'lỗi' })
  })

  it('docTrang: GET đúng URL, trả markdown', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resJson(200, { meta: {}, markdown: '# a', matMat: false }))
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.docTrang('p1', 't1')).resolves.toEqual({ markdown: '# a' })
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/pages/p1?taskId=t1')
    expect(init.method).toBe('GET')
  })

  // Ruling override: POST /api/files is raw bytes (not multipart), name via query string, mime via Content-Type.
  it('taiFile: POST /api/files?name=<encoded>, Content-Type = mime, body = bytes gốc', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resJson(200, { id: 'f1', url: '/api/files/f1', name: 'a b.m4a', mime: 'audio/mp4', size: 4 }))
    const khach = taoKhach({ ...day, fetchImpl })
    const du = new Uint8Array([1, 2, 3, 4])
    await expect(khach.taiFile('a b.m4a', du, 'audio/mp4', 't1')).resolves.toEqual({ id: 'f1', url: '/api/files/f1' })
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/files?name=a%20b.m4a&taskId=t1')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer nk:abc', 'Content-Type': 'audio/mp4' })
    expect(init.body).toEqual(du)
  })

  it('dayGiongLocal: PUT /api/agent/giong-local với body { giong }; non-2xx → LoiKhach', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(resJson(200, { ok: true })).mockResolvedValueOnce(resJson(400, { error: 'giong-sai' }))
    const khach = taoKhach({ ...day, fetchImpl })
    const giong = [{ id: 'local:a-ab12', ten: 'A', moTa: '' }]

    await expect(khach.dayGiongLocal(giong)).resolves.toBeUndefined()
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/giong-local')
    expect(init.method).toBe('PUT')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer nk:abc', 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ giong })

    await expect(khach.dayGiongLocal(giong)).rejects.toMatchObject({ status: 400, ma: 'giong-sai' })
  })

  it('timeout: taiFile dùng 300000 ms, các lệnh khác 30000 ms, signal tạo ra được gắn vào fetch', async () => {
    const signal = new AbortController().signal
    const taoSignal = vi.fn(() => signal)
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(200, { id: 'f1', url: '/api/files/f1' }))
      .mockResolvedValueOnce(resJson(200, { tasks: [] }))
    const khach = taoKhach({ ...day, fetchImpl, taoSignal })
    await khach.taiFile('a.m4a', new Uint8Array([1]), 'audio/mp4', 't1')
    await khach.layTasksCho()
    expect(taoSignal.mock.calls).toEqual([[300000], [30000]])
    const init = fetchImpl.mock.calls[0]?.[1] as RequestInit
    expect(init.signal).toBe(signal)
  })

  it('timeoutMs / timeoutTaiFileMs tuỳ chỉnh được', async () => {
    const taoSignal = vi.fn(() => new AbortController().signal)
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(200, { id: 'f1', url: '/api/files/f1' }))
      .mockResolvedValueOnce(resJson(200, {}))
    const khach = taoKhach({ ...day, fetchImpl, taoSignal, timeoutMs: 5000, timeoutTaiFileMs: 7000 })
    await khach.taiFile('a.m4a', new Uint8Array([1]), 'audio/mp4', 't1')
    await khach.nhan('t1')
    expect(taoSignal.mock.calls).toEqual([[7000], [5000]])
  })

  it('503, 503, 200 → thành công sau 3 lần gọi, nguDe(1000) rồi nguDe(2000)', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(503, {}))
      .mockResolvedValueOnce(resJson(503, {}))
      .mockResolvedValueOnce(resJson(200, {}))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    const khach = taoKhach({ ...day, fetchImpl, nguDe })
    await expect(khach.nhan('t1')).resolves.toBe('ok')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(nguDe.mock.calls).toEqual([[1000], [2000]])
  })

  it('400 → throw ngay, không retry', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(resJson(400, { error: 'bad' }))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    const khach = taoKhach({ ...day, fetchImpl, nguDe })
    await expect(khach.nhan('t1')).rejects.toMatchObject({ status: 400, ma: 'bad' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(nguDe).not.toHaveBeenCalled()
  })

  it('lỗi mạng cả 3 lần → throw LoiKhach status/ma null, cause là lỗi mạng cuối cùng', async () => {
    const loiCuoi = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
    const fetchImpl = vi.fn().mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(loiCuoi)
    const nguDe = vi.fn().mockResolvedValue(undefined)
    const khach = taoKhach({ ...day, fetchImpl, nguDe })
    await expect(khach.nhan('t1')).rejects.toMatchObject({ status: null, ma: null, cause: loiCuoi })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(nguDe.mock.calls).toEqual([[1000], [2000]])
  })

  it('LoiKhach là instance của Error, có tên trường status/ma', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(resJson(400, { error: 'bad' }))
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.nhan('t1')).rejects.toBeInstanceOf(LoiKhach)
  })

  it('5xx cả 3 lần → throw LoiKhach với status và ma từ body cuối, fetch ×3, nguDe(1000) rồi nguDe(2000)', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(503, { error: 'a' }))
      .mockResolvedValueOnce(resJson(502, { error: 'b' }))
      .mockResolvedValueOnce(resJson(500, { error: 'server_loi' }))
    const nguDe = vi.fn().mockResolvedValue(undefined)
    const khach = taoKhach({ ...day, fetchImpl, nguDe })
    await expect(khach.layTasksCho()).rejects.toMatchObject({ constructor: LoiKhach, status: 500, ma: 'server_loi' })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(nguDe.mock.calls).toEqual([[1000], [2000]])
  })

  // A 200 whose body is not the contract (a proxy page, a changed route) must be a LoiKhach the
  // loop can log as "NotionRay", not a TypeError blamed on the worker.
  it('2xx với body sai contract (thiếu tasks / markdown / id+url, hoặc không phải JSON) → LoiKhach "body không hợp lệ", không TypeError', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(resJson(200, {}))
      .mockResolvedValueOnce(new Response('<html>login</html>', { status: 200 }))
      .mockResolvedValueOnce(resJson(200, { markdown: 42 }))
      .mockResolvedValueOnce(resJson(200, { id: 'f1' }))
    const khach = taoKhach({ ...day, fetchImpl })
    const mong = { constructor: LoiKhach, message: 'NotionRay trả về body không hợp lệ', status: 200 }
    await expect(khach.layTasksCho()).rejects.toMatchObject(mong)
    await expect(khach.layTasksCho()).rejects.toMatchObject(mong)
    await expect(khach.docTrang('p1', 't1')).rejects.toMatchObject(mong)
    await expect(khach.taiFile('a.m4a', new Uint8Array([1]), 'audio/mp4', 't1')).rejects.toMatchObject(mong)
  })

  it('body không tới được (res.json() reject bằng AbortError, không phải SyntaxError) → LoiKhach "Không gọi được NotionRay" với cause', async () => {
    const abort = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })
    const res = { status: 200, json: () => Promise.reject(abort), body: null } as unknown as Response
    const fetchImpl = vi.fn().mockResolvedValueOnce(res)
    const khach = taoKhach({ ...day, fetchImpl })
    await expect(khach.docTrang('p1', 't1')).rejects.toMatchObject({ constructor: LoiKhach, message: 'Không gọi được NotionRay', status: null, cause: abort })
  })

  it('tienDo: POST /api/agent/tasks/:id/tien-do với body { manifest }; 200 → ok', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resJson(200, {}))
    const khach = taoKhach({ ...day, fetchImpl })
    const manifest = { videoId: 'v', files: [] }

    await expect(khach.tienDo('t1', manifest, vi.fn())).resolves.toBe('ok')
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://x/api/agent/tasks/t1/tien-do')
    expect(init.method).toBe('POST')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer nk:abc', 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body as string)).toEqual({ manifest })
  })

  it.each([
    [404, 'not_found'],
    [401, 'unauthorized'],
    [409, 'khong_dang_chay'],
    [409, 'khong_noi_tiep'],
    [413, 'payload_too_large'],
    [400, 'invalid_body'],
  ])('tienDo: %i %s → tu_choi kèm trạng thái, không ném', async (status, ma) => {
    const fetchImpl = vi.fn().mockResolvedValue(resJson(status, { error: ma }))
    const baoLy = vi.fn()
    await expect(taoKhach({ ...day, fetchImpl }).tienDo('t1', {}, baoLy)).resolves.toBe('tu_choi')
    expect(baoLy).toHaveBeenCalledWith(`${status} ${ma}`)
  })

  it.each([408, 429])('tienDo: %i là lỗi tạm → bo_qua, không phải tu_choi', async (status) => {
    const fetchImpl = vi.fn().mockResolvedValue(resJson(status, {}))
    const baoLy = vi.fn()
    await expect(taoKhach({ ...day, fetchImpl }).tienDo('t1', {}, baoLy)).resolves.toBe('bo_qua')
    expect(baoLy).toHaveBeenCalledWith(String(status))
  })

  it('tienDo: lỗi mạng → bo_qua kèm lý do, không ném', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error('ECONNRESET'))
    const baoLy = vi.fn()
    const khach = taoKhach({ ...day, fetchImpl, nguDe: async () => undefined })
    await expect(khach.tienDo('t1', {}, baoLy)).resolves.toBe('bo_qua')
    expect(baoLy).toHaveBeenCalledWith('Error: ECONNRESET')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('tienDo: ngân sách 10000 ms (không phải 30000 mặc định)', async () => {
    const taoSignal = vi.fn(() => new AbortController().signal)
    const fetchImpl = vi.fn().mockResolvedValue(resJson(200, {}))
    await taoKhach({ ...day, fetchImpl, taoSignal }).tienDo('t1', {}, vi.fn())
    expect(taoSignal.mock.calls).toEqual([[10000]])
  })

  it('tienDo: 5xx → bo_qua ngay, một lần gọi duy nhất, kèm trạng thái và mã', async () => {
    const fetchImpl = vi.fn().mockImplementation(async () => resJson(502, { error: 'bad_gateway' }))
    const baoLy = vi.fn()
    const khach = taoKhach({ ...day, fetchImpl, nguDe: async () => undefined })
    await expect(khach.tienDo('t1', {}, baoLy)).resolves.toBe('bo_qua')
    expect(baoLy).toHaveBeenCalledWith('502 bad_gateway')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
