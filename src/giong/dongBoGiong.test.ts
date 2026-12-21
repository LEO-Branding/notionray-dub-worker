import { describe, expect, it, vi } from 'vitest'
import { LoiKhach } from '../khach.js'
import { taoDongBoGiong, type TaoDongBoGiongTuyChon } from './dongBoGiong.js'
import type { GiongTrongKho, KhoGiong } from './khoGiong.js'

const URL_VIENEU = 'http://vieneu:8000'

function taoClone(slug: string, over: Partial<GiongTrongKho> = {}): GiongTrongKho {
  return { id: `local:${slug}-ab12`, ten: `Clone ${slug}`, moTa: '', nguon: 'clone', tenVieneu: `${slug}-ab12`, hien: true, denoise: true, duoi: '.wav', ...over }
}

function taoPreset(ten: string): GiongTrongKho {
  return { id: `local:p-${ten.toLowerCase()}`, ten, moTa: 'Preset', nguon: 'preset', tenVieneu: ten, hien: true }
}

type KhoGia = Pick<KhoGiong, 'danhSach' | 'hien' | 'duongClip' | 'dongBoPreset' | 'hong'>

function taoKhoGia(giong: GiongTrongKho[]): KhoGia & { dongBoPreset: ReturnType<typeof vi.fn> } {
  return {
    danhSach: () => giong,
    hien: () => giong.filter((g) => g.hien),
    duongClip: (id) => (giong.find((g) => g.id === id)?.nguon === 'clone' ? `/giong/clips/${id.slice(6)}.wav` : null),
    dongBoPreset: vi.fn(async () => undefined),
    hong: () => null,
  }
}

interface LanGoi {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
}

// Routes by path; `khoe` returns the /health status so tests can script a VieNeu restart.
function taoFetchGia(cau: { khoe?: () => number; giong?: unknown; napLoi?: (ten: string) => Response | null } = {}) {
  const lan: LanGoi[] = []
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const headers = (init?.headers ?? {}) as Record<string, string>
    lan.push({ url, method: init?.method ?? 'GET', headers, body: init?.body })
    if (url.endsWith('/health')) return new Response('{}', { status: (cau.khoe ?? (() => 200))() })
    if (url.endsWith('/v1/voices') && (init?.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify(cau.giong ?? { object: 'list', data: [] }), { status: 200 })
    }
    if (url.endsWith('/v1/voices') && init?.method === 'POST') {
      const ten = (init.body as FormData).get('name') as string
      return cau.napLoi?.(ten) ?? new Response(JSON.stringify({ id: ten, name: ten, description: '' }), { status: 200 })
    }
    throw new Error(`url không mong đợi: ${url}`)
  })
  return { fetchImpl: fetchImpl as unknown as typeof fetch, lan }
}

// A manual timer: nothing fires until the test says so, so every tick is explicit.
function taoHenTay() {
  const dangCho: { fn: () => void; ms: number; huy: boolean }[] = []
  const hen = (fn: () => void, ms: number): (() => void) => {
    const muc = { fn, ms, huy: false }
    dangCho.push(muc)
    return () => {
      muc.huy = true
    }
  }
  return {
    hen,
    dangCho,
    chay(ms: number) {
      for (const m of dangCho.filter((x) => !x.huy && x.ms === ms)) m.fn()
    },
  }
}

const docClip = vi.fn(async (p: string) => new TextEncoder().encode(`clip:${p}`))

function dung(over: Partial<TaoDongBoGiongTuyChon> & { kho: KhoGia }) {
  const log = vi.fn()
  const fetchGia = taoFetchGia()
  const dongBo = taoDongBoGiong({
    khach: { dayGiongLocal: vi.fn(async () => undefined) },
    url: URL_VIENEU,
    key: '',
    fetchImpl: fetchGia.fetchImpl,
    docClip,
    log,
    ...over,
  })
  return { dongBo, log, fetchGia }
}

const doiMicrotask = () => new Promise<void>((r) => setTimeout(r, 0))

describe('napMot / napVaoVieneu', () => {
  it('napMot: một multipart POST với name, file tên tenVieneu+duoi, denoise theo bản ghi, Bearer khi có key', async () => {
    const clone = taoClone('lan', { denoise: false, duoi: '.mp3' })
    const fetchGia = taoFetchGia()
    const { dongBo } = dung({ kho: taoKhoGia([clone]), fetchImpl: fetchGia.fetchImpl, key: 'k1' })

    await dongBo.napMot(clone)

    expect(fetchGia.lan).toHaveLength(1)
    const [l] = fetchGia.lan as [LanGoi]
    expect(l.url).toBe(`${URL_VIENEU}/v1/voices`)
    expect(l.method).toBe('POST')
    expect(l.headers).toMatchObject({ Authorization: 'Bearer k1' })
    const form = l.body as FormData
    expect(form.get('name')).toBe('lan-ab12')
    expect(form.get('denoise')).toBe('false')
    expect(form.has('description')).toBe(false)
    const tep = form.get('file') as File
    expect(tep.name).toBe('lan-ab12.mp3')
    expect(await tep.text()).toBe('clip:/giong/clips/lan-ab12.wav')
  })

  it('napMot: denoise mặc định true, không gửi Authorization khi key rỗng', async () => {
    const clone = taoClone('lan')
    delete clone.denoise
    const fetchGia = taoFetchGia()
    const { dongBo } = dung({ kho: taoKhoGia([clone]), fetchImpl: fetchGia.fetchImpl })

    await dongBo.napMot(clone)

    const [l] = fetchGia.lan as [LanGoi]
    expect((l.body as FormData).get('denoise')).toBe('true')
    expect(Object.keys(l.headers).map((k) => k.toLowerCase())).not.toContain('authorization')
  })

  it('napMot: non-2xx → ném Error mang error.message của VieNeu', async () => {
    const clone = taoClone('lan')
    const fetchGia = taoFetchGia({ napLoi: () => new Response(JSON.stringify({ error: { message: 'Clip quá ngắn' } }), { status: 422 }) })
    const { dongBo } = dung({ kho: taoKhoGia([clone]), fetchImpl: fetchGia.fetchImpl })

    await expect(dongBo.napMot(clone)).rejects.toThrow('Clip quá ngắn')
  })

  it('napVaoVieneu: mỗi clone một POST (kể cả clone đang ẩn), bỏ qua preset', async () => {
    const kho = taoKhoGia([taoClone('a'), taoClone('b', { hien: false }), taoPreset('Binh')])
    const { dongBo, fetchGia } = dung({ kho })

    await dongBo.napVaoVieneu()

    const ten = fetchGia.lan.filter((l) => l.method === 'POST').map((l) => (l.body as FormData).get('name'))
    expect(ten).toEqual(['a-ab12', 'b-ab12'])
  })

  it('napVaoVieneu: một clone lỗi không chặn các clone còn lại — log rồi resolve', async () => {
    const kho = taoKhoGia([taoClone('a'), taoClone('b'), taoClone('c')])
    const fetchGia = taoFetchGia({ napLoi: (ten) => (ten === 'b-ab12' ? new Response(JSON.stringify({ error: { message: 'hỏng' } }), { status: 400 }) : null) })
    const { dongBo, log } = dung({ kho, fetchImpl: fetchGia.fetchImpl })

    await expect(dongBo.napVaoVieneu()).resolves.toBeUndefined()

    const ten = fetchGia.lan.filter((l) => l.method === 'POST').map((l) => (l.body as FormData).get('name'))
    expect(ten).toEqual(['a-ab12', 'b-ab12', 'c-ab12'])
    expect(log.mock.calls.some(([s]) => String(s).includes('b-ab12') && String(s).includes('hỏng'))).toBe(true)
  })

  it('napVaoVieneu: gọi đồng thời dùng chung MỘT lượt — mỗi clone đúng một POST; xong rồi gọi lại thì nạp lại', async () => {
    const kho = taoKhoGia([taoClone('a'), taoClone('b')])
    const { dongBo, fetchGia } = dung({ kho })

    await Promise.all([dongBo.napVaoVieneu(), dongBo.napVaoVieneu(), dongBo.napVaoVieneu(), dongBo.napVaoVieneu()])
    expect(fetchGia.lan.filter((l) => l.method === 'POST')).toHaveLength(2)

    await dongBo.napVaoVieneu()
    expect(fetchGia.lan.filter((l) => l.method === 'POST')).toHaveLength(4)
  })
})

describe('layPreset', () => {
  it('lấy name có gender khác rỗng và không phải tenVieneu của clone trong kho', async () => {
    const fetchGia = taoFetchGia({
      giong: {
        object: 'list',
        data: [
          { id: 'Binh', name: 'Binh', gender: 'male' },
          { id: 'Ly', name: 'Ly', gender: 'female' },
          { id: 'lan-ab12', name: 'lan-ab12', gender: '' },
          { id: 'cu-zz99', name: 'cu-zz99' },
          { id: 'Trung', name: 'trung-ab12', gender: 'male' },
        ],
      },
    })
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('trung')]), fetchImpl: fetchGia.fetchImpl, key: 'k' })

    await expect(dongBo.layPreset()).resolves.toEqual(['Binh', 'Ly'])
    expect(fetchGia.lan[0]).toMatchObject({ url: `${URL_VIENEU}/v1/voices`, method: 'GET', headers: { Authorization: 'Bearer k' } })
  })

  it('HTTP lỗi → ném', async () => {
    const fetchImpl = vi.fn(async () => new Response('x', { status: 500 })) as unknown as typeof fetch
    const { dongBo } = dung({ kho: taoKhoGia([]), fetchImpl })
    await expect(dongBo.layPreset()).rejects.toThrow(/500/)
  })
})

describe('dayLenNotion', () => {
  it('chỉ gửi giọng hiện, đúng thứ tự, chỉ { id, ten, moTa }', async () => {
    const kho = taoKhoGia([taoClone('a', { moTa: 'mô tả' }), taoClone('an', { hien: false }), taoPreset('Binh')])
    const dayGiongLocal = vi.fn(async () => undefined)
    const { dongBo } = dung({ kho, khach: { dayGiongLocal } })

    await expect(dongBo.dayLenNotion()).resolves.toEqual({ ok: true })

    expect(dayGiongLocal).toHaveBeenCalledWith([
      { id: 'local:a-ab12', ten: 'Clone a', moTa: 'mô tả' },
      { id: 'local:p-binh', ten: 'Binh', moTa: 'Preset' },
    ])
    expect(dongBo.ketQuaDayCuoi()).toMatchObject({ ok: true, loi: null })
    expect(dongBo.ketQuaDayCuoi().luc).toMatch(/^\d{4}-\d\d-\d\dT/)
  })

  it('hai lần gọi chồng nhau: PUT đi đúng thứ tự, lần cuối mang danh sách mới nhất, ketQuaDayCuoi theo lần cuối', async () => {
    let giong = [taoClone('a')]
    const kho: KhoGia = { ...taoKhoGia([]), danhSach: () => giong, hien: () => giong.filter((g) => g.hien) }
    const thuTu: string[] = []
    let mo!: () => void
    const chan = new Promise<void>((r) => (mo = r))
    const dayGiongLocal = vi.fn(async (ds: { id: string }[]) => {
      thuTu.push(`bat-dau:${ds.length}`)
      if (thuTu.length === 1) await chan
      thuTu.push(`xong:${ds.length}`)
    })
    const { dongBo } = dung({ kho, khach: { dayGiongLocal } })

    const p1 = dongBo.dayLenNotion()
    await doiMicrotask()
    giong = [taoClone('a'), taoClone('b')]
    const p2 = dongBo.dayLenNotion()
    await doiMicrotask()
    expect(dayGiongLocal).toHaveBeenCalledTimes(1)
    mo()
    await Promise.all([p1, p2])

    expect(thuTu).toEqual(['bat-dau:1', 'xong:1', 'bat-dau:2', 'xong:2'])
    expect(dongBo.ketQuaDayCuoi()).toMatchObject({ ok: true, loi: null })
  })

  it('một lần đẩy lỗi không làm hỏng chuỗi: lần sau vẫn chạy', async () => {
    const dayGiongLocal = vi.fn().mockRejectedValueOnce(new Error('mạng')).mockResolvedValue(undefined)
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('a')]), khach: { dayGiongLocal } })
    const [a, b] = await Promise.all([dongBo.dayLenNotion(), dongBo.dayLenNotion()])
    expect(a).toEqual({ ok: false, loi: 'mạng' })
    expect(b).toEqual({ ok: true })
  })

  it('khach ném → { ok:false }, ghi vào ketQuaDayCuoi kèm status và mã, không ném', async () => {
    const dayGiongLocal = vi.fn(async () => {
      throw new LoiKhach('NotionRay trả về 400', 400, 'giong-sai')
    })
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('a')]), khach: { dayGiongLocal } })

    const kq = await dongBo.dayLenNotion()

    expect(kq).toMatchObject({ ok: false })
    expect((kq as { loi: string }).loi).toContain('400')
    expect((kq as { loi: string }).loi).toContain('giong-sai')
    expect(dongBo.ketQuaDayCuoi()).toMatchObject({ ok: false, loi: (kq as { loi: string }).loi })
    expect(dongBo.ketQuaDayCuoi().luc).not.toBeNull()
  })

  it('lỗi mạng không phải LoiKhach cũng không ném', async () => {
    const dayGiongLocal = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('a')]), khach: { dayGiongLocal } })
    await expect(dongBo.dayLenNotion()).resolves.toEqual({ ok: false, loi: 'fetch failed' })
  })

  it.each([
    ['ten rỗng sau trim', { ten: '   ' }],
    ['ten > 64 ký tự', { ten: 'x'.repeat(65) }],
    ['moTa > 200 ký tự', { moTa: 'y'.repeat(201) }],
    ['id sai dạng', { id: 'local:Hoa_Thuong' }],
  ])('vi phạm giới hạn NotionRay (%s) → từ chối, không gọi dayGiongLocal', async (_ten, over) => {
    const dayGiongLocal = vi.fn(async () => undefined)
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('a', over)]), khach: { dayGiongLocal } })

    const kq = await dongBo.dayLenNotion()

    expect(kq.ok).toBe(false)
    expect(dayGiongLocal).not.toHaveBeenCalled()
    expect(dongBo.ketQuaDayCuoi()).toMatchObject({ ok: false })
  })

  it('hơn 100 giọng hiện → từ chối, không gọi dayGiongLocal', async () => {
    const nhieu = Array.from({ length: 101 }, (_, i) => taoClone(`g${i}`))
    const dayGiongLocal = vi.fn(async () => undefined)
    const { dongBo } = dung({ kho: taoKhoGia(nhieu), khach: { dayGiongLocal } })

    expect((await dongBo.dayLenNotion()).ok).toBe(false)
    expect(dayGiongLocal).not.toHaveBeenCalled()
  })

  it('chưa đẩy lần nào → ketQuaDayCuoi rỗng', () => {
    const { dongBo } = dung({ kho: taoKhoGia([]) })
    expect(dongBo.ketQuaDayCuoi()).toEqual({ ok: false, loi: null, luc: null })
  })
})

describe('batDau', () => {
  it('thứ tự khởi động: health → preset → nạp clone → đẩy Notion; không chặn người gọi', async () => {
    const thuTu: string[] = []
    const kho = taoKhoGia([taoClone('a')])
    kho.dongBoPreset.mockImplementation(async (ten: string[]) => {
      thuTu.push(`dongBoPreset:${ten.join(',')}`)
    })
    const fetchGia = taoFetchGia({ giong: { data: [{ name: 'Binh', gender: 'male' }] } })
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      thuTu.push(`${init?.method ?? 'GET'} ${url.slice(URL_VIENEU.length)}`)
      return fetchGia.fetchImpl(input, init)
    }) as unknown as typeof fetch
    const dayGiongLocal = vi.fn(async () => {
      thuTu.push('day')
    })
    const h = taoHenTay()
    const { dongBo } = dung({ kho, fetchImpl, khach: { dayGiongLocal }, hen: h.hen })

    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(thuTu).toContain('day'))

    expect(thuTu).toEqual(['GET /health', 'GET /v1/voices', 'dongBoPreset:Binh', 'POST /v1/voices', 'day'])
    dungLai()
  })

  it('VieNeu chưa sống: log MỘT lần, thăm lại mỗi 5 s, sống rồi mới chạy các bước', async () => {
    let trangThai = 503
    const fetchGia = taoFetchGia({ khoe: () => trangThai })
    const dayGiongLocal = vi.fn(async () => undefined)
    const h = taoHenTay()
    const { dongBo, log } = dung({ kho: taoKhoGia([taoClone('a')]), fetchImpl: fetchGia.fetchImpl, khach: { dayGiongLocal }, hen: h.hen })

    const dungLai = dongBo.batDau()
    await doiMicrotask()
    h.chay(5000)
    await doiMicrotask()
    h.chay(5000)
    await doiMicrotask()
    expect(dayGiongLocal).not.toHaveBeenCalled()
    expect(log.mock.calls.filter(([s]) => String(s).includes('VieNeu'))).toHaveLength(1)

    trangThai = 200
    h.chay(5000)
    await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalledTimes(1))
    dungLai()
  })

  it('fetch ném (VieNeu tắt hẳn) vẫn coi là chưa sống, không có rejection', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    const h = taoHenTay()
    const { dongBo } = dung({ kho: taoKhoGia([]), fetchImpl, hen: h.hen })

    const dungLai = dongBo.batDau()
    await doiMicrotask()
    h.chay(5000)
    await doiMicrotask()
    dungLai()
  })

  it('health chuyển 503 → 200 thì nạp lại clone; 200 → 200 thì không', async () => {
    let trangThai = 200
    const fetchGia = taoFetchGia({ khoe: () => trangThai })
    const h = taoHenTay()
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('a')]), fetchImpl: fetchGia.fetchImpl, hen: h.hen })
    const soPost = () => fetchGia.lan.filter((l) => l.method === 'POST').length

    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(soPost()).toBe(1))

    h.chay(30_000)
    await doiMicrotask()
    expect(soPost()).toBe(1)

    trangThai = 503
    h.chay(30_000)
    await doiMicrotask()
    trangThai = 200
    h.chay(30_000)
    await vi.waitFor(() => expect(soPost()).toBe(2))
    dungLai()
  })

  it('bước khởi động lỗi chỉ bị log, các bước sau vẫn chạy', async () => {
    const fetchGia = taoFetchGia()
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith('/v1/voices') && (init?.method ?? 'GET') === 'GET') return new Response('x', { status: 500 })
      return fetchGia.fetchImpl(input, init)
    }) as unknown as typeof fetch
    const dayGiongLocal = vi.fn(async () => undefined)
    const h = taoHenTay()
    const { dongBo, log } = dung({ kho: taoKhoGia([taoClone('a')]), fetchImpl, khach: { dayGiongLocal }, hen: h.hen })

    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalledTimes(1))

    expect(log.mock.calls.some(([s]) => String(s).includes('preset'))).toBe(true)
    dungLai()
  })

  it('hàm dừng huỷ vòng thăm 5 s: không thăm thêm', async () => {
    const fetchGia = taoFetchGia({ khoe: () => 503 })
    const h = taoHenTay()
    const { dongBo } = dung({ kho: taoKhoGia([]), fetchImpl: fetchGia.fetchImpl, hen: h.hen })

    const dungLai = dongBo.batDau()
    await doiMicrotask()
    dungLai()
    const soLan = fetchGia.lan.length
    h.chay(5000)
    await doiMicrotask()

    expect(h.dangCho.every((m) => m.huy)).toBe(true)
    expect(fetchGia.lan).toHaveLength(soLan)
  })

  it('dừng sau khi đã sống: bộ canh 30 s bị huỷ', async () => {
    const fetchGia = taoFetchGia()
    const dayGiongLocal = vi.fn(async () => undefined)
    const h = taoHenTay()
    const { dongBo } = dung({ kho: taoKhoGia([]), fetchImpl: fetchGia.fetchImpl, khach: { dayGiongLocal }, hen: h.hen })

    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalled())
    dungLai()

    expect(h.dangCho.filter((m) => m.ms === 30_000).every((m) => m.huy)).toBe(true)
  })
})

describe('chuẩn hoá khi đẩy và thử lại', () => {
  it('bản ghi có tên NFD chưa cắt được đẩy dạng đã cắt + NFC; moTa luôn là chuỗi', async () => {
    const g = taoClone('a', { ten: '  Mai Ánh '.normalize('NFD'), moTa: 'Êm'.normalize('NFD') })
    const dayGiongLocal = vi.fn(async () => undefined)
    const { dongBo } = dung({ kho: taoKhoGia([g]), khach: { dayGiongLocal } })

    expect(await dongBo.dayLenNotion()).toEqual({ ok: true })

    expect(dayGiongLocal).toHaveBeenCalledWith([{ id: g.id, ten: 'Mai Ánh'.normalize('NFC'), moTa: 'Êm'.normalize('NFC') }])
  })

  it('tên 64 ký tự sau khi cắt là hợp lệ, 65 thì bị từ chối trước khi gọi', async () => {
    const dayGiongLocal = vi.fn(async () => undefined)
    const ok = dung({ kho: taoKhoGia([taoClone('a', { ten: ` ${'x'.repeat(64)} ` })]), khach: { dayGiongLocal } })
    expect(await ok.dongBo.dayLenNotion()).toEqual({ ok: true })
    const dai = dung({ kho: taoKhoGia([taoClone('b', { ten: 'x'.repeat(65) })]), khach: { dayGiongLocal } })
    expect((await dai.dongBo.dayLenNotion()).ok).toBe(false)
    expect(dayGiongLocal).toHaveBeenCalledTimes(1)
  })

  it('nhịp 30 s sau lần đẩy lỗi thì đẩy lại; sau lần đẩy thành công thì không', async () => {
    let hong = true
    const dayGiongLocal = vi.fn(async () => {
      if (hong) throw new Error('503')
    })
    const h = taoHenTay()
    const { dongBo } = dung({ kho: taoKhoGia([taoClone('a')]), khach: { dayGiongLocal }, hen: h.hen })

    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(dongBo.ketQuaDayCuoi().luc).not.toBeNull())

    hong = false
    h.chay(30_000)
    await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(dongBo.ketQuaDayCuoi().ok).toBe(true))

    h.chay(30_000)
    await doiMicrotask()
    await doiMicrotask()
    expect(dayGiongLocal).toHaveBeenCalledTimes(2)
    dungLai()
  })

  it('kho hỏng: không đẩy danh sách rỗng lên NotionRay và batDau không chạm VieNeu', async () => {
    const dayGiongLocal = vi.fn(async () => undefined)
    const kho = { ...taoKhoGia([]), hong: () => 'giong.json hỏng (x): y' }
    const h = taoHenTay()
    const { dongBo, fetchGia } = dung({ kho, khach: { dayGiongLocal }, hen: h.hen })

    expect(await dongBo.dayLenNotion()).toMatchObject({ ok: false, loi: expect.stringContaining('giong.json hỏng') })
    dongBo.batDau()()
    await doiMicrotask()

    expect(dayGiongLocal).not.toHaveBeenCalled()
    expect(fetchGia.lan).toHaveLength(0)
    expect(kho.dongBoPreset).not.toHaveBeenCalled()
  })

  it('nhịp 30 s gặp 4xx vĩnh viễn: ghi log đúng một lần cho mỗi lỗi khác nhau', async () => {
    let ma = 'invalid_giong'
    const dayGiongLocal = vi.fn(async () => {
      throw new LoiKhach('NotionRay trả về 400', 400, ma)
    })
    const h = taoHenTay()
    const { dongBo, log } = dung({ kho: taoKhoGia([taoClone('a')]), khach: { dayGiongLocal }, hen: h.hen })
    const dem = () => log.mock.calls.filter(([s]) => String(s).includes('invalid_giong')).length

    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(dongBo.ketQuaDayCuoi().luc).not.toBeNull())
    expect(dem()).toBe(1)
    for (let i = 0; i < 3; i++) {
      h.chay(30_000)
      await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalledTimes(2 + i))
      await doiMicrotask()
    }
    expect(dem()).toBe(1)

    ma = 'invalid_khac'
    h.chay(30_000)
    await vi.waitFor(() => expect(log.mock.calls.filter(([s]) => String(s).includes('từ chối') && String(s).includes('invalid_khac'))).toHaveLength(1))
    dungLai()
  })

  it('nhịp 30 s gặp 5xx tạm thời: không ghi log từ chối', async () => {
    const dayGiongLocal = vi.fn(async () => {
      throw new LoiKhach('NotionRay trả về 503', 503, null)
    })
    const h = taoHenTay()
    const { dongBo, log } = dung({ kho: taoKhoGia([taoClone('a')]), khach: { dayGiongLocal }, hen: h.hen })
    const dungLai = dongBo.batDau()
    await vi.waitFor(() => expect(dongBo.ketQuaDayCuoi().luc).not.toBeNull())
    h.chay(30_000)
    await vi.waitFor(() => expect(dayGiongLocal).toHaveBeenCalledTimes(2))
    await doiMicrotask()
    expect(log.mock.calls.some(([s]) => String(s).includes('từ chối'))).toBe(false)
    dungLai()
  })
})
