import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { slugGiong, taoKhoGiong, type FsKho } from './khoGiong.js'

function taoFsBo(): FsKho & { tep: Map<string, Uint8Array>; loiGhi: { bat: boolean }; nhatKy: string[] } {
  const tep = new Map<string, Uint8Array>()
  const nhatKy: string[] = []
  const loiGhi = { bat: false }
  return {
    tep,
    loiGhi,
    nhatKy,
    docTep: async (p) => tep.get(p) ?? null,
    ghiTep: async (p, du) => {
      if (loiGhi.bat) throw new Error('đĩa đầy')
      tep.set(p, du)
    },
    ghiTepBen: async (p, du) => {
      if (loiGhi.bat) throw new Error('đĩa đầy')
      nhatKy.push(`ben:${p}`)
      tep.set(p, du)
    },
    xoaTep: async (p) => void tep.delete(p),
    doiTen: async (tu, den) => {
      nhatKy.push(`doiTen:${tu}`)
      const du = tep.get(tu)
      if (!du) throw new Error('thiếu tệp')
      tep.set(den, du)
      tep.delete(tu)
    },
  }
}

const GOC = 'giong'
const CLIP = new Uint8Array([1, 2, 3])
const JSON_P = join(GOC, 'giong.json')
const docJson = (fs: ReturnType<typeof taoFsBo>) => JSON.parse(new TextDecoder().decode(fs.tep.get(JSON_P)))

function taoKho(fs = taoFsBo(), ngauNhien: () => string = () => '7f3k') {
  return { fs, kho: taoKhoGiong({ thuMuc: GOC, fs, ngauNhien }) }
}

function dayHauTo(...hauTo: string[]): () => string {
  return () => hauTo.shift() ?? 'zzzz'
}

describe('slugGiong', () => {
  it('bỏ dấu tiếng Việt, đ thành d, gom ký tự lạ thành một dấu gạch', () => {
    expect(slugGiong('Giọng Đức Ân!')).toBe('giong-duc-an')
  })

  it('cắt ở 43 ký tự và bỏ gạch cuối do cắt để lại', () => {
    expect(slugGiong('a'.repeat(42) + ' bbbb')).toBe('a'.repeat(42))
    expect(slugGiong('x'.repeat(100))).toHaveLength(43)
  })

  it('rỗng sau khi làm sạch → giong', () => {
    expect(slugGiong('!!!')).toBe('giong')
  })
})

describe('taoKhoGiong', () => {
  it('giong.json không phải JSON → nap không ném, hong() nêu tệp và lý do, kho rỗng', async () => {
    const { fs, kho } = taoKho()
    fs.tep.set(JSON_P, new TextEncoder().encode('{ không phải json'))
    await kho.nap()
    expect(kho.hong()).toContain(`giong.json hỏng (${JSON_P}):`)
    expect(kho.danhSach()).toEqual([])
    expect(kho.tenVieneu('local:a-1234')).toBeNull()
  })

  it('giong.json sai định dạng → hong() nêu lý do', async () => {
    const { fs, kho } = taoKho()
    fs.tep.set(JSON_P, new TextEncoder().encode('{"phienBan":2,"giong":[]}'))
    await kho.nap()
    expect(kho.hong()).toBe(`giong.json hỏng (${JSON_P}): không đúng định dạng phiên bản 1`)
  })

  it('kho hỏng: mọi thao tác ghi bị từ chối và tệp hỏng còn nguyên', async () => {
    const { fs, kho } = taoKho()
    const hong = new TextEncoder().encode('{ không phải json')
    fs.tep.set(JSON_P, hong)
    await kho.nap()
    await expect(kho.themClone('A', '', CLIP, '.wav')).rejects.toThrow('giong.json hỏng')
    await expect(kho.sua('local:a-1234', { hien: false })).rejects.toThrow('giong.json hỏng')
    await expect(kho.xoa('local:a-1234')).rejects.toThrow('giong.json hỏng')
    await expect(kho.sapXep([])).rejects.toThrow('giong.json hỏng')
    await expect(kho.dongBoPreset(['Binh'])).rejects.toThrow('giong.json hỏng')
    expect(fs.tep.get(JSON_P)).toBe(hong)
    expect([...fs.tep.keys()]).toEqual([JSON_P])
  })

  it('thiếu tệp không phải hỏng', async () => {
    const { kho } = taoKho()
    await kho.nap()
    expect(kho.hong()).toBeNull()
  })

  it('luu ghi tệp tạm bền (fsync) rồi mới đổi tên', async () => {
    const { fs, kho } = taoKho()
    await kho.nap()
    await kho.themClone('A', '', CLIP, '.wav')
    expect(fs.nhatKy).toEqual([`ben:${JSON_P}.tmp`, `doiTen:${JSON_P}.tmp`])
  })

  it('nap kho trống → danhSach rỗng', async () => {
    const { kho } = taoKho()
    await kho.nap()
    expect(kho.danhSach()).toEqual([])
  })

  it('themClone sinh id bất biến, ghi clip và json', async () => {
    const { fs, kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai Anh', '', CLIP, '.wav')
    expect(g).toMatchObject({ id: 'local:mai-anh-7f3k', tenVieneu: 'mai-anh-7f3k', hien: true, nguon: 'clone', denoise: true, duoi: '.wav' })
    expect(fs.tep.get(join(GOC, 'mai-anh-7f3k.wav'))).toEqual(CLIP)
    expect(docJson(fs)).toEqual({ phienBan: 1, giong: [g] })
  })

  it('lưu denoise và đuôi viết thường', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('A', '', CLIP, '.WAV', false)
    expect(g.denoise).toBe(false)
    expect(g.duoi).toBe('.wav')
  })

  it('duongClip trả đường dẫn đầy đủ; preset và id lạ → null', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai Anh', '', CLIP, '.mp3')
    await kho.dongBoPreset(['Nam'])
    expect(kho.duongClip(g.id)).toBe(join(GOC, 'mai-anh-7f3k.mp3'))
    expect(kho.duongClip('local:p-nam')).toBeNull()
    expect(kho.duongClip('local:khong-co')).toBeNull()
  })

  it('đuôi không hỗ trợ → ném lỗi và không ghi gì', async () => {
    const { fs, kho } = taoKho()
    await kho.nap()
    await expect(kho.themClone('A', '', CLIP, '.exe')).rejects.toThrow('Định dạng')
    expect(fs.tep.size).toBe(0)
  })

  it('kiểm tra ten và moTa', async () => {
    const { kho } = taoKho()
    await kho.nap()
    await expect(kho.themClone('   ', '', CLIP, '.wav')).rejects.toThrow('Tên')
    await expect(kho.themClone('a'.repeat(65), '', CLIP, '.wav')).rejects.toThrow('Tên')
    await expect(kho.themClone('A', 'm'.repeat(201), CLIP, '.wav')).rejects.toThrow('Mô tả')
  })

  it('đụng hậu tố ngẫu nhiên → bốc hậu tố mới', async () => {
    const { kho } = taoKho(taoFsBo(), dayHauTo('aaaa', 'aaaa', 'bbbb'))
    await kho.nap()
    await kho.themClone('X', '', CLIP, '.wav')
    const g2 = await kho.themClone('X', '', CLIP, '.wav')
    expect(g2.id).toBe('local:x-bbbb')
  })

  it('ngauNhien mặc định cho 4 ký tự [a-z0-9]', async () => {
    const kho = taoKhoGiong({ thuMuc: GOC, fs: taoFsBo() })
    await kho.nap()
    const g = await kho.themClone('Mai', '', CLIP, '.wav')
    expect(g.id).toMatch(/^local:mai-[a-z0-9]{4}$/)
  })

  it('đổi tên giữ nguyên id và tenVieneu; sua không đổi được id', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai Anh', '', CLIP, '.wav')
    const moi = await kho.sua(g.id, { ten: 'Cô Mai', id: 'local:khac', tenVieneu: 'khac' } as never)
    expect(moi).toMatchObject({ id: g.id, tenVieneu: g.tenVieneu, ten: 'Cô Mai' })
    expect(kho.tim(g.id)).toEqual(moi)
  })

  it('sua giọng không có trong kho → lỗi', async () => {
    const { kho } = taoKho()
    await kho.nap()
    await expect(kho.sua('local:nope', { ten: 'A' })).rejects.toThrow('Giọng local không có trong kho')
  })

  it('xoa bỏ mục và tệp clip', async () => {
    const { fs, kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai Anh', '', CLIP, '.wav')
    await kho.xoa(g.id)
    expect(kho.danhSach()).toEqual([])
    expect(fs.tep.has(join(GOC, 'mai-anh-7f3k.wav'))).toBe(false)
    expect(docJson(fs).giong).toEqual([])
  })

  it('sapXep đổi thứ tự', async () => {
    const { kho } = taoKho(taoFsBo(), dayHauTo('aaaa', 'bbbb', 'cccc'))
    await kho.nap()
    const a = await kho.themClone('A', '', CLIP, '.wav')
    const b = await kho.themClone('B', '', CLIP, '.wav')
    const c = await kho.themClone('C', '', CLIP, '.wav')
    await kho.sapXep([c.id, a.id, b.id])
    expect(kho.danhSach().map((g) => g.id)).toEqual([c.id, a.id, b.id])
  })

  it('dongBoPreset thêm preset ẩn, chạy lại không thêm gì', async () => {
    const { kho } = taoKho()
    await kho.nap()
    await kho.dongBoPreset(['Mai Anh', 'Nam'])
    await kho.dongBoPreset(['Mai Anh', 'Nam'])
    expect(kho.danhSach().map((g) => g.id)).toEqual(['local:p-mai-anh', 'local:p-nam'])
    expect(kho.danhSach()[0]).toMatchObject({ hien: false, nguon: 'preset', moTa: '', ten: 'Mai Anh', tenVieneu: 'Mai Anh' })
  })

  it('preset giữ nguyên dù VieNeu không còn liệt kê', async () => {
    const { kho } = taoKho()
    await kho.nap()
    await kho.dongBoPreset(['Nam'])
    await kho.dongBoPreset([])
    expect(kho.danhSach()).toHaveLength(1)
  })

  it('preset trùng id (cùng slug, khác tên) → thêm -2, -3', async () => {
    const { kho } = taoKho()
    await kho.nap()
    await kho.dongBoPreset(['Hải Đăng', 'Hai Dang', 'Hải-Đăng'])
    expect(kho.danhSach().map((g) => g.id)).toEqual(['local:p-hai-dang', 'local:p-hai-dang-2', 'local:p-hai-dang-3'])
    await kho.dongBoPreset(['Hai Dang'])
    expect(kho.danhSach()).toHaveLength(3)
  })

  it('hai themClone đồng thời đều được lưu', async () => {
    const { fs, kho } = taoKho(taoFsBo(), dayHauTo('aaaa', 'bbbb'))
    await kho.nap()
    await Promise.all([kho.themClone('A', '', CLIP, '.wav'), kho.themClone('B', '', CLIP, '.wav')])
    expect(kho.danhSach()).toHaveLength(2)
    expect(docJson(fs).giong).toHaveLength(2)
  })

  it('giọng hiện thứ 101 bị từ chối, cả khi bật hien', async () => {
    let n = 0
    const { kho } = taoKho(taoFsBo(), () => String(n++).padStart(4, '0'))
    await kho.nap()
    await kho.dongBoPreset(['Thêm'])
    for (let i = 0; i < 100; i++) await kho.themClone(`G${i}`, '', CLIP, '.wav')
    await expect(kho.themClone('Thừa', '', CLIP, '.wav')).rejects.toThrow('100')
    await expect(kho.sua('local:p-them', { hien: true })).rejects.toThrow('100')
    expect(kho.hien()).toHaveLength(100)
  })

  it('nạp lại từ cùng fs ra cùng danh sách', async () => {
    const { fs, kho } = taoKho()
    await kho.nap()
    await kho.themClone('Mai Anh', 'mô tả', CLIP, '.wav', false)
    await kho.dongBoPreset(['Nam'])
    const kho2 = taoKhoGiong({ thuMuc: GOC, fs })
    await kho2.nap()
    expect(kho2.danhSach()).toEqual(kho.danhSach())
  })

  it('tim, tenVieneu, hien; dữ liệu trả về không sửa ngược được vào kho', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai', '', CLIP, '.wav')
    await kho.dongBoPreset(['Nam'])
    expect(kho.tim(g.id)).toEqual(g)
    expect(kho.tim('local:nope')).toBeNull()
    expect(kho.tenVieneu(g.id)).toBe('mai-7f3k')
    expect(kho.tenVieneu('local:nope')).toBeNull()
    expect(kho.hien().map((x) => x.id)).toEqual([g.id])
    ;(kho.tim(g.id) as { ten: string }).ten = 'HACK'
    ;(kho.danhSach()[0] as { ten: string }).ten = 'HACK'
    ;(kho.hien()[0] as { ten: string }).ten = 'HACK'
    expect(kho.tim(g.id)?.ten).toBe('Mai')
  })

  it('một thao tác lỗi không làm hỏng các thao tác sau, và không đổi trạng thái', async () => {
    const { fs, kho } = taoKho(taoFsBo(), dayHauTo('aaaa', 'bbbb'))
    await kho.nap()
    fs.loiGhi.bat = true
    await expect(kho.themClone('A', '', CLIP, '.wav')).rejects.toThrow('đĩa đầy')
    expect(kho.danhSach()).toEqual([])
    fs.loiGhi.bat = false
    await kho.themClone('B', '', CLIP, '.wav')
    expect(kho.danhSach()).toHaveLength(1)
  })
})

describe('chuẩn hoá tên và mô tả', () => {
  it('themClone cắt khoảng trắng đầu/cuối tên; tên toàn khoảng trắng bị từ chối', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('  Mai Anh  ', '', CLIP, '.wav')
    expect(g.ten).toBe('Mai Anh')
    expect(kho.tim(g.id)?.ten).toBe('Mai Anh')
    await expect(kho.themClone('   ', '', CLIP, '.wav')).rejects.toThrow('Tên giọng phải dài 1–64 ký tự')
  })

  it('themClone lưu tên và mô tả dạng NFC', async () => {
    const { fs, kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai Ánh'.normalize('NFD'), 'Giọng nữ êm'.normalize('NFD'), CLIP, '.wav')
    expect(g.ten).toBe('Mai Ánh'.normalize('NFC'))
    expect(g.moTa).toBe('Giọng nữ êm'.normalize('NFC'))
    expect(docJson(fs).giong[0].ten).toBe('Mai Ánh'.normalize('NFC'))
  })

  it('sua cắt khoảng trắng và đưa về NFC; tên toàn khoảng trắng bị từ chối', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const g = await kho.themClone('Mai', '', CLIP, '.wav')
    const moi = await kho.sua(g.id, { ten: '  Mai Ánh '.normalize('NFD'), moTa: 'Êm'.normalize('NFD') })
    expect(moi.ten).toBe('Mai Ánh'.normalize('NFC'))
    expect(moi.moTa).toBe('Êm'.normalize('NFC'))
    await expect(kho.sua(g.id, { ten: '   ' })).rejects.toThrow('Tên giọng phải dài 1–64 ký tự')
  })

  it('dongBoPreset chuẩn hoá tên hiển thị nhưng giữ nguyên tenVieneu', async () => {
    const { kho } = taoKho()
    await kho.nap()
    const goc = ' Bình '.normalize('NFD')
    await kho.dongBoPreset([goc])
    const g = kho.danhSach()[0]
    expect(g?.ten).toBe('Bình')
    expect(g?.tenVieneu).toBe(goc)
  })
})
