// The two task kinds this worker handles — the single source for vong.ts's filter and index.ts's
// dispatch table, so a kind added in one place cannot be forgotten in the other.
export const LOAI_TASK = ['phu_de', 'long_tieng'] as const
export type LoaiTask = (typeof LOAI_TASK)[number]

export function laLoaiTask(s: string): s is LoaiTask {
  return (LOAI_TASK as readonly string[]).includes(s)
}

// What a handler hands back to the loop: page markdown to append via /xong, or a fixed line for /loi.
export type KetQuaTask = { markdown: string } | { thongBao: string }

export interface AgentTask {
  id: string
  loai: string
  pageId: string
  prompt: string
  duLieu: Record<string, unknown> | null
  trangThai: string
  loi: string | null
  createdAt: string
}

export class LoiKhach extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly ma: string | null,
    tuyChon?: { cause: unknown },
  ) {
    super(message, tuyChon)
    this.name = 'LoiKhach'
  }
}

export interface Khach {
  layTasksCho(): Promise<AgentTask[]>
  nhan(id: string): Promise<'ok' | 'da_nhan'>
  xong(id: string, markdown: string): Promise<'ok' | 'sai_trang_thai' | 'trang_da_xoa'>
  loi(id: string, thongBao: string): Promise<void>
  docTrang(pageId: string, taskId: string): Promise<{ markdown: string }>
  taiFile(ten: string, du: Uint8Array, mime: string, taskId: string): Promise<{ id: string; url: string }>
  dayGiongLocal(giong: { id: string; ten: string; moTa: string }[]): Promise<void>
  // Publishes the cumulative manifest while the dub is still running. Never throws, because
  // progress is a bonus and the final /xong still carries the whole manifest; the reason of any
  // failure goes to `baoLy`. 'tu_choi' is a 4xx no later post of this task can get past (no route,
  // bad key, task left dang_chay, manifest over the cap — it only grows); 'bo_qua' is transient.
  tienDo(id: string, manifest: unknown, baoLy: (ly: string) => void): Promise<'ok' | 'bo_qua' | 'tu_choi'>
}

interface TaoKhachTuyChon {
  notionUrl: string
  notionKey: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  // Uploads carry up to 9 MiB of audio, so they get their own, much longer budget.
  timeoutTaiFileMs?: number
  nguDe?: (ms: number) => Promise<void>
  // Injectable only so tests can assert which budget each call used — an `AbortSignal.timeout`
  // signal itself is opaque about its duration.
  taoSignal?: (ms: number) => AbortSignal
}

// Between-attempt delays for the "3 attempts total" retry policy.
const DO_TRE_MS = [1000, 2000]
const SO_LAN_TOI_DA = 3
const TIMEOUT_TIEN_DO_MS = 10_000

function nguDeMacDinh(ms: number): Promise<void> {
  return new Promise((giaiQuyet) => setTimeout(giaiQuyet, ms))
}

// `error` is the only field the server contract guarantees on a JSON error body; anything else is not our concern here.
function layMa(than: unknown): string | null {
  if (than !== null && typeof than === 'object' && 'error' in than) {
    const loi = (than as { error: unknown }).error
    if (typeof loi === 'string') return loi
  }
  return null
}

// Only a missing/non-JSON body (a bare 200, an empty 204) is `null`. A body that fails to ARRIVE
// (the timeout fires after the headers, the socket drops) is a network failure like any other
// and must not be mistaken for "the server sent nothing".
async function docThan(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch (err) {
    if (err instanceof SyntaxError) return null
    throw new LoiKhach('Không gọi được NotionRay', null, null, { cause: err })
  }
}

// The 2xx contracts are first-party, but a proxy page or a changed route would otherwise reach
// the handlers as `undefined.tasks` — a TypeError the loop logs as an internal worker bug.
function laObject(u: unknown): u is Record<string, unknown> {
  return typeof u === 'object' && u !== null
}

function loiThanSai(status: number): LoiKhach {
  return new LoiKhach('NotionRay trả về body không hợp lệ', status, null)
}

interface GoiTuyChon {
  jsonBody?: unknown
  rawBody?: Uint8Array
  contentType?: string
  timeoutMs?: number
  // Attempts before giving up; defaults to SO_LAN_TOI_DA. 1 = no retry.
  soLan?: number
}

interface KetQuaGoi {
  status: number
  ma: string | null
  du: unknown
}

export function taoKhach(c: TaoKhachTuyChon): Khach {
  const fetchImpl = c.fetchImpl ?? fetch
  const nguDe = c.nguDe ?? nguDeMacDinh
  const timeoutMs = c.timeoutMs ?? 30_000
  const timeoutTaiFileMs = c.timeoutTaiFileMs ?? 300_000
  const taoSignal = c.taoSignal ?? ((ms: number) => AbortSignal.timeout(ms))

  async function guiMot(method: string, url: string, tuyChon: GoiTuyChon): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${c.notionKey}` }
    // BodyInit is exported by undici-types but not re-declared as a global, so name the concrete union instead.
    let body: string | Uint8Array | undefined
    if (tuyChon.jsonBody !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(tuyChon.jsonBody)
    } else if (tuyChon.rawBody !== undefined) {
      headers['Content-Type'] = tuyChon.contentType ?? 'application/octet-stream'
      body = tuyChon.rawBody
    }
    return fetchImpl(url, { method, headers, body, signal: taoSignal(tuyChon.timeoutMs ?? timeoutMs) })
  }

  // Network errors and 5xx retry up to SO_LAN_TOI_DA attempts with DO_TRE_MS between them; any other
  // status (including 4xx) returns immediately so the caller maps it without a wasted retry.
  async function goi(method: string, path: string, tuyChon: GoiTuyChon = {}): Promise<KetQuaGoi> {
    const url = `${c.notionUrl}${path}`
    const soLan = tuyChon.soLan ?? SO_LAN_TOI_DA
    for (let lan = 0; lan < soLan; lan++) {
      let res: Response
      try {
        res = await guiMot(method, url, tuyChon)
      } catch (err) {
        if (lan < soLan - 1) {
          await nguDe(DO_TRE_MS[lan] as number)
          continue
        }
        // Timeout (AbortError), DNS, TLS and bad-URL failures all end here with the same fixed
        // message — the last underlying error rides along as `cause` for the worker log.
        throw new LoiKhach('Không gọi được NotionRay', null, null, { cause: err })
      }
      if (res.status >= 500) {
        if (lan < soLan - 1) {
          // The abandoned response would otherwise hold its socket until GC.
          await res.body?.cancel().catch(() => undefined)
          await nguDe(DO_TRE_MS[lan] as number)
          continue
        }
        const than = await docThan(res)
        throw new LoiKhach(`NotionRay trả về ${res.status}`, res.status, layMa(than))
      }
      const than = await docThan(res)
      return { status: res.status, ma: layMa(than), du: than }
    }
    // Unreachable: the loop above always returns or throws within SO_LAN_TOI_DA iterations;
    // this only satisfies TS's control-flow analysis for the function's return type.
    throw new LoiKhach('Không gọi được NotionRay', null, null)
  }

  function layLoi(r: KetQuaGoi): LoiKhach {
    return new LoiKhach(`NotionRay trả về ${r.status}`, r.status, r.ma)
  }

  async function layTasksCho(): Promise<AgentTask[]> {
    const r = await goi('GET', '/api/agent/tasks?trangThai=cho')
    if (r.status >= 200 && r.status < 300) {
      if (!laObject(r.du) || !Array.isArray(r.du['tasks'])) throw loiThanSai(r.status)
      return r.du['tasks'] as AgentTask[]
    }
    throw layLoi(r)
  }

  async function nhan(id: string): Promise<'ok' | 'da_nhan'> {
    const r = await goi('POST', `/api/agent/tasks/${id}/nhan`)
    if (r.status >= 200 && r.status < 300) return 'ok'
    if (r.status === 409) return 'da_nhan'
    throw layLoi(r)
  }

  async function xong(id: string, markdown: string): Promise<'ok' | 'sai_trang_thai' | 'trang_da_xoa'> {
    const r = await goi('POST', `/api/agent/tasks/${id}/xong`, { jsonBody: { markdown } })
    if (r.status >= 200 && r.status < 300) return 'ok'
    if (r.status === 409) return 'sai_trang_thai'
    if (r.status === 404) return 'trang_da_xoa'
    throw layLoi(r)
  }

  async function loi(id: string, thongBao: string): Promise<void> {
    const r = await goi('POST', `/api/agent/tasks/${id}/loi`, { jsonBody: { thongBao } })
    if (r.status >= 200 && r.status < 300) return
    if (r.status === 409) return // already closed by someone else — treat as done, not an error
    throw layLoi(r)
  }

  async function docTrang(pageId: string, taskId: string): Promise<{ markdown: string }> {
    const r = await goi('GET', `/api/agent/pages/${pageId}?taskId=${encodeURIComponent(taskId)}`)
    if (r.status >= 200 && r.status < 300) {
      if (!laObject(r.du) || typeof r.du['markdown'] !== 'string') throw loiThanSai(r.status)
      return { markdown: r.du['markdown'] }
    }
    throw layLoi(r)
  }

  async function taiFile(ten: string, du: Uint8Array, mime: string, taskId: string): Promise<{ id: string; url: string }> {
    const r = await goi('POST', `/api/files?name=${encodeURIComponent(ten)}&taskId=${encodeURIComponent(taskId)}`, {
      rawBody: du,
      contentType: mime,
      timeoutMs: timeoutTaiFileMs,
    })
    if (r.status >= 200 && r.status < 300) {
      if (!laObject(r.du) || typeof r.du['id'] !== 'string' || typeof r.du['url'] !== 'string') throw loiThanSai(r.status)
      return { id: r.du['id'], url: r.du['url'] }
    }
    throw layLoi(r)
  }

  async function dayGiongLocal(giong: { id: string; ten: string; moTa: string }[]): Promise<void> {
    const r = await goi('PUT', '/api/agent/giong-local', { jsonBody: { giong } })
    if (r.status >= 200 && r.status < 300) return
    throw layLoi(r)
  }

  async function tienDo(id: string, manifest: unknown, baoLy: (ly: string) => void): Promise<'ok' | 'bo_qua' | 'tu_choi'> {
    try {
      // One short attempt: posts are cumulative and idempotent, so the next chunk's post repairs a
      // lost one, while retrying would only stall the dub behind a hanging server.
      const r = await goi('POST', `/api/agent/tasks/${id}/tien-do`, { jsonBody: { manifest }, timeoutMs: TIMEOUT_TIEN_DO_MS, soLan: 1 })
      if (r.status >= 200 && r.status < 300) return 'ok'
      baoLy(r.ma === null ? String(r.status) : `${r.status} ${r.ma}`)
      if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) return 'tu_choi'
    } catch (err) {
      // A network failure is a LoiKhach with a generic message; the cause (ECONNRESET, timeout) is what the log needs.
      const goc = err instanceof Error && err.cause instanceof Error ? err.cause : err
      if (err instanceof LoiKhach && err.status !== null) baoLy(err.ma === null ? String(err.status) : `${err.status} ${err.ma}`)
      else baoLy(goc instanceof Error ? `${goc.name}: ${goc.message}` : String(goc))
    }
    return 'bo_qua'
  }

  return { layTasksCho, nhan, xong, loi, docTrang, taiFile, dayGiongLocal, tienDo }
}
