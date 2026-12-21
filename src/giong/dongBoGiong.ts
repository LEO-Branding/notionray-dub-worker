import { LoiKhach, type Khach } from '../khach.js'
import type { GiongTrongKho, KhoGiong } from './khoGiong.js'

export interface DongBoGiong {
  napMot(g: GiongTrongKho): Promise<void>
  napVaoVieneu(): Promise<void>
  layPreset(): Promise<string[]>
  dayLenNotion(): Promise<{ ok: true } | { ok: false; loi: string }>
  ketQuaDayCuoi(): { ok: boolean; loi: string | null; luc: string | null }
  batDau(): () => void
}

export interface TaoDongBoGiongTuyChon {
  kho: Pick<KhoGiong, 'danhSach' | 'hien' | 'duongClip' | 'dongBoPreset' | 'hong'>
  khach: Pick<Khach, 'dayGiongLocal'>
  url: string
  key: string
  fetchImpl?: typeof fetch
  docClip: (p: string) => Promise<Uint8Array>
  log: (s: string) => void
  // Repeating timer; returns its cancel function.
  hen?: (fn: () => void, ms: number) => () => void
}

const THAM_DO_KHOE_MS = 5_000
const CANH_KHOE_MS = 30_000
const TIMEOUT_KHOE_MS = 5_000
const TIMEOUT_VIENEU_MS = 60_000

// NotionRay's own limits for PUT /api/agent/giong-local; checked here so a bad row yields a
// readable reason on the clone page instead of a bare 400.
const RE_ID = /^local:[a-z0-9-]{1,48}$/
const TEN_TOI_DA = 64
const MO_TA_TOI_DA = 200
const SO_GIONG_TOI_DA = 100

function henMacDinh(fn: () => void, ms: number): () => void {
  const t = setInterval(fn, ms)
  return () => clearInterval(t)
}

function thongBaoLoi(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

// The checked value is exactly the sent value; an older or hand-edited giong.json may hold untrimmed or NFD text.
const tenDay = (g: GiongTrongKho): string => g.ten.normalize('NFC').trim()
const moTaDay = (g: GiongTrongKho): string => (g.moTa ?? '').normalize('NFC')

function kiemTraTruocKhiDay(giong: readonly GiongTrongKho[]): string | null {
  if (giong.length > SO_GIONG_TOI_DA) return `Quá ${SO_GIONG_TOI_DA} giọng đang hiện (${giong.length})`
  for (const g of giong) {
    if (!RE_ID.test(g.id)) return `Mã giọng không hợp lệ: ${g.id}`
    const ten = tenDay(g).length
    if (ten < 1 || ten > TEN_TOI_DA) return `Tên giọng ${g.id} phải dài 1–${TEN_TOI_DA} ký tự`
    if (moTaDay(g).length > MO_TA_TOI_DA) return `Mô tả giọng ${g.id} dài quá ${MO_TA_TOI_DA} ký tự`
  }
  return null
}

export function taoDongBoGiong(o: TaoDongBoGiongTuyChon): DongBoGiong {
  const fetchImpl = o.fetchImpl ?? fetch
  const hen = o.hen ?? henMacDinh
  let ketQuaDay: { ok: boolean; loi: string | null; luc: string | null } = { ok: false, loi: null, luc: null }
  let dangNap: Promise<void> | null = null
  // A 4xx will not heal by retrying, yet the 30 s tick keeps retrying; remember what was already logged.
  let loiVinhVien: string | null = null
  let loiVinhVienDaLog: string | null = null
  // Pushes run one after another and each reads the store when its turn comes, so a slow or
  // retried older PUT can never land after a newer one and leave NotionRay with a stale list.
  let chuoiDay: Promise<unknown> = Promise.resolve()

  function tieuDe(): Record<string, string> {
    return o.key === '' ? {} : { Authorization: `Bearer ${o.key}` }
  }

  // VieNeu answers errors as { error: { message } }; the clone page shows that text as-is.
  async function loiTuPhanHoi(res: Response): Promise<Error> {
    const text = await res.text()
    try {
      const m = (JSON.parse(text) as { error?: { message?: unknown } }).error?.message
      if (typeof m === 'string' && m !== '') return new Error(m)
    } catch {
      // Not JSON: fall through to the raw body.
    }
    return new Error(`VieNeu HTTP ${res.status}${text === '' ? '' : `: ${text.slice(0, 200)}`}`)
  }

  async function napMot(g: GiongTrongKho): Promise<void> {
    const duong = o.kho.duongClip(g.id)
    if (duong === null) throw new Error(`Giọng ${g.id} không có clip để nạp`)
    const du = await o.docClip(duong)
    const form = new FormData()
    form.append('name', g.tenVieneu)
    form.append('file', new Blob([du as Uint8Array<ArrayBuffer>]), `${g.tenVieneu}${g.duoi ?? '.wav'}`)
    form.append('denoise', String(g.denoise ?? true))
    const res = await fetchImpl(`${o.url}/v1/voices`, {
      method: 'POST',
      headers: tieuDe(),
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_VIENEU_MS),
    })
    if (!res.ok) throw await loiTuPhanHoi(res)
    await res.body?.cancel()
  }

  async function napTatCa(): Promise<void> {
    const clones = o.kho.danhSach().filter((g) => g.nguon === 'clone')
    let loi = 0
    for (const g of clones) {
      try {
        await napMot(g)
      } catch (err) {
        loi++
        o.log(`không nạp được giọng ${g.tenVieneu} vào VieNeu: ${thongBaoLoi(err)}`)
      }
    }
    o.log(`nạp giọng clone vào VieNeu: ${clones.length - loi}/${clones.length}`)
  }

  // The local client calls this from up to 4 workers at once after a VieNeu restart, and the
  // health watcher can fire at the same moment: they share one pass so no clip is posted twice.
  function napVaoVieneu(): Promise<void> {
    dangNap ??= napTatCa().finally(() => {
      dangNap = null
    })
    return dangNap
  }

  async function layPreset(): Promise<string[]> {
    const res = await fetchImpl(`${o.url}/v1/voices`, { headers: tieuDe(), signal: AbortSignal.timeout(TIMEOUT_VIENEU_MS) })
    if (!res.ok) throw await loiTuPhanHoi(res)
    const than = (await res.json()) as { data?: { name?: unknown; gender?: unknown }[] }
    // VieNeu also lists clones it still holds in memory, including ones deleted from the store.
    // Built-ins always carry a gender and API-enrolled clones never do, so gender tells them apart.
    const cloneTrongKho = new Set(o.kho.danhSach().filter((g) => g.nguon === 'clone').map((g) => g.tenVieneu))
    return (Array.isArray(than.data) ? than.data : [])
      .filter((v): v is { name: string; gender: string } => typeof v.name === 'string' && typeof v.gender === 'string' && v.gender !== '')
      .map((v) => v.name)
      .filter((ten) => !cloneTrongKho.has(ten))
  }

  async function dayMotLan(): Promise<{ ok: true } | { ok: false; loi: string }> {
    const luc = new Date().toISOString()
    // Pushing from an unreadable store would send an empty list and wipe the voices NotionRay last had.
    const hong = o.kho.hong()
    if (hong !== null) {
      const loi = `Kho giọng hỏng, không đẩy lên NotionRay: ${hong}`
      ketQuaDay = { ok: false, loi, luc: null }
      return { ok: false, loi }
    }
    const hien = o.kho.hien()
    const viPham = kiemTraTruocKhiDay(hien)
    let loi: string | null = viPham
    loiVinhVien = null
    if (viPham === null) {
      try {
        await o.khach.dayGiongLocal(hien.map((g) => ({ id: g.id, ten: tenDay(g), moTa: moTaDay(g) })))
        loiVinhVienDaLog = null
      } catch (err) {
        loi = err instanceof LoiKhach && err.ma !== null ? `${err.message} (${err.ma})` : thongBaoLoi(err)
        if (err instanceof LoiKhach && err.status !== null && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) loiVinhVien = loi
      }
    }
    ketQuaDay = { ok: loi === null, loi, luc }
    return loi === null ? { ok: true } : { ok: false, loi }
  }

  // dayMotLan never throws, so a failed push cannot poison the chain.
  function dayLenNotion(): Promise<{ ok: true } | { ok: false; loi: string }> {
    const kq = chuoiDay.then(dayMotLan)
    chuoiDay = kq
    return kq
  }

  async function khoe(): Promise<boolean> {
    try {
      const res = await fetchImpl(`${o.url}/health`, { signal: AbortSignal.timeout(TIMEOUT_KHOE_MS) })
      await res.body?.cancel()
      return res.ok
    } catch {
      return false
    }
  }

  // Each boot step is isolated: VieNeu being half-ready or NotionRay being down must not
  // strand the later steps, and nothing here may become an unhandled rejection.
  async function buoc(ten: string, viec: () => Promise<unknown>): Promise<void> {
    try {
      await viec()
    } catch (err) {
      o.log(`đồng bộ giọng local — ${ten} lỗi: ${thongBaoLoi(err)}`)
    }
  }

  function batDau(): () => void {
    if (o.kho.hong() !== null) return () => undefined
    let dung = false
    let danhThuc: (() => void) | null = null
    let huyCanh: (() => void) | null = null

    // Resolves on the next tick, or at once when stopped, so stopping never waits out a 5 s sleep.
    function nghi(ms: number): Promise<void> {
      return new Promise((xong) => {
        let daXong = false
        let huy: (() => void) | null = null
        const ketThuc = (): void => {
          if (daXong) return
          daXong = true
          huy?.()
          danhThuc = null
          xong()
        }
        danhThuc = ketThuc
        huy = hen(ketThuc, ms)
        // A timer that fired before `hen` returned could not cancel itself yet.
        if (daXong) huy()
      })
    }

    function canhKhoe(): void {
      let khoeTruoc = true
      let dangKiem = false
      huyCanh = hen(() => {
        if (dangKiem) return
        dangKiem = true
        void (async () => {
          const ok = await khoe()
          if (ok && !khoeTruoc) await buoc('nạp lại clone', napVaoVieneu)
          khoeTruoc = ok
          // A push right after a NotionRay deploy can fail (503 agent_unavailable) and the client gives up; retry on the tick.
          if (!ketQuaDay.ok && ketQuaDay.luc !== null) {
            await dayLenNotion()
            if (loiVinhVien !== null && loiVinhVien !== loiVinhVienDaLog) {
              loiVinhVienDaLog = loiVinhVien
              o.log(`NotionRay từ chối danh sách giọng local, không thử lại được: ${loiVinhVien}`)
            }
          }
        })().finally(() => {
          dangKiem = false
        })
      }, CANH_KHOE_MS)
    }

    async function khoiDong(): Promise<void> {
      let daLog = false
      while (!dung && !(await khoe())) {
        if (!daLog) {
          o.log('đang chờ VieNeu sẵn sàng (/health) để nạp giọng local')
          daLog = true
        }
        await nghi(THAM_DO_KHOE_MS)
      }
      if (dung) return
      canhKhoe()
      await buoc('lấy preset', async () => o.kho.dongBoPreset(await layPreset()))
      await buoc('nạp clone', napVaoVieneu)
      const kq = await dayLenNotion()
      if (!kq.ok) o.log(`đẩy danh sách giọng local lên NotionRay lỗi: ${kq.loi}`)
      // Already reported on the line above; the tick must not repeat the same rejection.
      loiVinhVienDaLog = loiVinhVien
    }

    void khoiDong().catch((err: unknown) => o.log(`đồng bộ giọng local lỗi: ${thongBaoLoi(err)}`))

    return () => {
      dung = true
      danhThuc?.()
      huyCanh?.()
    }
  }

  return { napMot, napVaoVieneu, layPreset, dayLenNotion, ketQuaDayCuoi: () => ketQuaDay, batDau }
}
