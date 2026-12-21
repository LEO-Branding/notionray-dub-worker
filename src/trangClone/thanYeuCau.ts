import type { IncomingMessage } from 'node:http'

export class LoiYeuCau extends Error {
  constructor(
    message: string,
    readonly trangThai: number,
  ) {
    super(message)
    this.name = 'LoiYeuCau'
  }
}

export const TRAN_BYTE = 20 * 1024 * 1024
// Multipart framing and the text fields add a little on top of the clip itself.
const TRAN_THAN = TRAN_BYTE + 64 * 1024

const QUA_LON = `Clip quá lớn (tối đa ${TRAN_BYTE / 1024 / 1024} MB)`

// Counts what actually streams in, so a client that lies about (or omits) Content-Length still
// cannot make the worker buffer an unbounded body. On overflow the stream errors WITHOUT
// cancelling `req`: destroying a half-read request would reset the socket before the 400 can be sent.
function docCoTran(req: IncomingMessage, khiVuot: () => void): ReadableStream<Uint8Array> {
  let tong = 0
  const lan = req[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(dieuKhien) {
      const { done, value } = (await lan.next()) as IteratorResult<Buffer>
      if (done) {
        dieuKhien.close()
        return
      }
      tong += value.byteLength
      if (tong > TRAN_THAN) {
        khiVuot()
        dieuKhien.error(new LoiYeuCau(QUA_LON, 400))
        return
      }
      dieuKhien.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
    },
  })
}

export async function docFormData(req: IncomingMessage): Promise<FormData> {
  const khaiBao = Number(req.headers['content-length'])
  if (Number.isFinite(khaiBao) && khaiBao > TRAN_THAN) throw new LoiYeuCau(QUA_LON, 400)
  let vuot = false
  try {
    return await new Request('http://x' + (req.url ?? '/'), {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: docCoTran(req, () => (vuot = true)),
      duplex: 'half',
    } as RequestInit & { duplex: 'half' }).formData()
  } catch (err) {
    // undici may wrap the stream error, so the flag is the reliable signal.
    if (vuot) throw new LoiYeuCau(QUA_LON, 400)
    if (err instanceof LoiYeuCau) throw err
    throw new LoiYeuCau('Không đọc được dữ liệu tải lên', 400)
  }
}

export async function docJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  // A cross-site form can send text/plain without a preflight; requiring JSON forces one.
  if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
    throw new LoiYeuCau('Cần Content-Type: application/json', 415)
  }
  const manh: Buffer[] = []
  let tong = 0
  for await (const m of req) {
    tong += (m as Buffer).length
    if (tong > 64 * 1024) throw new LoiYeuCau('Nội dung yêu cầu quá lớn', 400)
    manh.push(m as Buffer)
  }
  try {
    const v: unknown = JSON.parse(Buffer.concat(manh).toString('utf8') || '{}')
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object')
    return v as Record<string, unknown>
  } catch {
    throw new LoiYeuCau('JSON không hợp lệ', 400)
  }
}
