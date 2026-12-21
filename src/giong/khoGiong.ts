import { randomInt } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface GiongTrongKho {
  id: string
  ten: string
  moTa: string
  nguon: 'clone' | 'preset'
  tenVieneu: string
  hien: boolean
  // Clone-only: VieNeu forgets enrolled voices on restart, so re-enrolment must reproduce what the owner previewed.
  denoise?: boolean
  duoi?: string
}

export interface FsKho {
  docTep(p: string): Promise<Uint8Array | null>
  ghiTep(p: string, du: Uint8Array): Promise<void>
  // Same as ghiTep but fsyncs before returning, so a rename after it cannot publish an empty file after a crash.
  ghiTepBen(p: string, du: Uint8Array): Promise<void>
  xoaTep(p: string): Promise<void>
  doiTen(tu: string, den: string): Promise<void>
}

export interface KhoGiong {
  nap(): Promise<void>
  // Non-null when giong.json was unreadable at nap(): local voices are off and every write is refused.
  hong(): string | null
  danhSach(): readonly GiongTrongKho[]
  hien(): readonly GiongTrongKho[]
  tim(id: string): GiongTrongKho | null
  tenVieneu(id: string): string | null
  themClone(ten: string, moTa: string, clip: Uint8Array, duoi: string, denoise?: boolean): Promise<GiongTrongKho>
  duongClip(id: string): string | null
  sua(id: string, thay: Partial<Pick<GiongTrongKho, 'ten' | 'moTa' | 'hien'>>): Promise<GiongTrongKho>
  xoa(id: string): Promise<void>
  sapXep(ids: string[]): Promise<void>
  dongBoPreset(tenPreset: string[]): Promise<void>
}

const TIEN_TO = 'local:'
const TOI_DA_HIEN = 100
const DUOI_CHO_PHEP = ['.wav', '.mp3', '.flac', '.ogg', '.m4a']
const KY_TU_HAU_TO = 'abcdefghijklmnopqrstuvwxyz0123456789'
// Ids must fit 48 chars after `local:`; the longer form is the clone `<slug>-xxxx` (5 extra), so 43 + 5 = 48.
const SLUG_TOI_DA = 43

export function slugGiong(ten: string): string {
  const slug = ten
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_TOI_DA)
    .replace(/-+$/, '')
  return slug === '' ? 'giong' : slug
}

function fsMacDinh(): FsKho {
  return {
    async docTep(p) {
      try {
        return await readFile(p)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw err
      }
    },
    async ghiTep(p, du) {
      await mkdir(dirname(p), { recursive: true })
      await writeFile(p, du)
    },
    async ghiTepBen(p, du) {
      await mkdir(dirname(p), { recursive: true })
      const f = await open(p, 'w')
      try {
        await f.writeFile(du)
        await f.sync()
      } finally {
        await f.close()
      }
    },
    xoaTep: (p) => rm(p, { force: true }),
    doiTen: (tu, den) => rename(tu, den),
  }
}

function ngauNhienMacDinh(): string {
  let kq = ''
  for (let i = 0; i < 4; i++) kq += KY_TU_HAU_TO[randomInt(KY_TU_HAU_TO.length)]
  return kq
}

const KHONG_CO = 'Giọng local không có trong kho'

function kiemTen(ten: string): string {
  // NFC + trim must match what dongBoGiong sends: NotionRay counts UTF-16 units on the trimmed value.
  const gon = ten.normalize('NFC').trim()
  if (gon.length < 1 || gon.length > 64) throw new Error('Tên giọng phải dài 1–64 ký tự')
  return gon
}

function kiemMoTa(moTa: string): string {
  const gon = moTa.normalize('NFC')
  if (gon.length > 200) throw new Error('Mô tả giọng tối đa 200 ký tự')
  return gon
}

function laGiong(v: unknown): v is GiongTrongKho {
  if (typeof v !== 'object' || v === null) return false
  const g = v as Record<string, unknown>
  return (
    typeof g.id === 'string' &&
    typeof g.ten === 'string' &&
    typeof g.moTa === 'string' &&
    (g.nguon === 'clone' || g.nguon === 'preset') &&
    typeof g.tenVieneu === 'string' &&
    typeof g.hien === 'boolean'
  )
}

export function taoKhoGiong(o: { thuMuc: string; fs?: FsKho; ngauNhien?: () => string }): KhoGiong {
  const fs = o.fs ?? fsMacDinh()
  const ngauNhien = o.ngauNhien ?? ngauNhienMacDinh
  const duongJson = join(o.thuMuc, 'giong.json')
  let ds: GiongTrongKho[] = []
  let lyDoHong: string | null = null
  let chuoi: Promise<void> = Promise.resolve()

  // A rejected mutation must not poison the chain, so the stored tail always resolves.
  function tuan<T>(viec: () => Promise<T>): Promise<T> {
    const kq = chuoi.then(() => {
      if (lyDoHong !== null) throw new Error(lyDoHong)
      return viec()
    })
    chuoi = kq.then(
      () => undefined,
      () => undefined,
    )
    return kq
  }

  // Memory only changes after the write succeeded, so a failed write leaves memory and disk in agreement.
  async function luu(moi: GiongTrongKho[]): Promise<void> {
    const tam = `${duongJson}.tmp`
    await fs.ghiTepBen(tam, new TextEncoder().encode(JSON.stringify({ phienBan: 1, giong: moi }, null, 2)))
    await fs.doiTen(tam, duongJson)
    ds = moi
  }

  function kiemHien(moi: GiongTrongKho[]): void {
    if (moi.filter((g) => g.hien).length > TOI_DA_HIEN) throw new Error(`Chỉ được hiện tối đa ${TOI_DA_HIEN} giọng`)
  }

  function duongClipCuaGiong(g: GiongTrongKho): string | null {
    return g.nguon === 'clone' && g.duoi ? join(o.thuMuc, g.tenVieneu + g.duoi) : null
  }

  return {
    async nap() {
      lyDoHong = null
      const tho = await fs.docTep(duongJson)
      if (tho === null || tho.length === 0) {
        ds = []
        return
      }
      // A bad file only turns local voices off and locks the store: resetting to empty would let the next
      // write overwrite the owner's voices, and throwing would take OpenAI dubbing down with it.
      const hong = (lyDo: string): void => {
        ds = []
        lyDoHong = `giong.json hỏng (${duongJson}): ${lyDo}`
      }
      let du: { phienBan?: unknown; giong?: unknown }
      try {
        du = JSON.parse(new TextDecoder().decode(tho)) as { phienBan?: unknown; giong?: unknown }
      } catch (err) {
        hong(err instanceof Error ? err.message : String(err))
        return
      }
      if (du.phienBan !== 1 || !Array.isArray(du.giong) || !du.giong.every(laGiong)) {
        hong('không đúng định dạng phiên bản 1')
        return
      }
      ds = du.giong
    },

    hong: () => lyDoHong,

    danhSach: () => ds.map((g) => ({ ...g })),
    hien: () => ds.filter((g) => g.hien).map((g) => ({ ...g })),
    tim(id) {
      const g = ds.find((x) => x.id === id)
      return g ? { ...g } : null
    },
    tenVieneu: (id) => ds.find((x) => x.id === id)?.tenVieneu ?? null,

    themClone: (ten, moTa, clip, duoi, denoise = true) =>
      tuan(async () => {
        const tenGon = kiemTen(ten)
        const moTaGon = kiemMoTa(moTa)
        const duoiThuong = duoi.toLowerCase()
        if (!DUOI_CHO_PHEP.includes(duoiThuong)) throw new Error(`Định dạng clip không hỗ trợ: ${duoi}`)
        kiemHien([...ds, { hien: true } as GiongTrongKho])

        const slug = slugGiong(tenGon)
        let tenVieneu: string
        do tenVieneu = `${slug}-${ngauNhien()}`
        while (ds.some((g) => g.id === TIEN_TO + tenVieneu))

        const g: GiongTrongKho = {
          id: TIEN_TO + tenVieneu,
          ten: tenGon,
          moTa: moTaGon,
          nguon: 'clone',
          tenVieneu,
          hien: true,
          denoise,
          duoi: duoiThuong,
        }
        const duongClip = join(o.thuMuc, tenVieneu + duoiThuong)
        await fs.ghiTep(duongClip, clip)
        try {
          await luu([...ds, g])
        } catch (err) {
          await fs.xoaTep(duongClip).catch(() => undefined)
          throw err
        }
        return { ...g }
      }),

    duongClip(id) {
      const g = ds.find((x) => x.id === id)
      return g ? duongClipCuaGiong(g) : null
    },

    sua: (id, thay) =>
      tuan(async () => {
        const cu = ds.find((x) => x.id === id)
        if (!cu) throw new Error(KHONG_CO)
        // Pick fields explicitly: id and tenVieneu are immutable even if a caller smuggles them in.
        const moi: GiongTrongKho = {
          ...cu,
          ten: thay.ten === undefined ? cu.ten : kiemTen(thay.ten),
          moTa: thay.moTa === undefined ? cu.moTa : kiemMoTa(thay.moTa),
          hien: thay.hien ?? cu.hien,
        }
        const ds2 = ds.map((x) => (x.id === id ? moi : x))
        kiemHien(ds2)
        await luu(ds2)
        return { ...moi }
      }),

    xoa: (id) =>
      tuan(async () => {
        const g = ds.find((x) => x.id === id)
        if (!g) throw new Error(KHONG_CO)
        await luu(ds.filter((x) => x.id !== id))
        const clip = duongClipCuaGiong(g)
        if (clip) await fs.xoaTep(clip)
      }),

    sapXep: (ids) =>
      tuan(async () => {
        const duoc = new Set<string>()
        const truoc: GiongTrongKho[] = []
        for (const id of ids) {
          const g = ds.find((x) => x.id === id)
          if (!g) throw new Error(KHONG_CO)
          if (duoc.has(id)) continue
          duoc.add(id)
          truoc.push(g)
        }
        await luu([...truoc, ...ds.filter((x) => !duoc.has(x.id))])
      }),

    dongBoPreset: (tenPreset) =>
      tuan(async () => {
        const moi = [...ds]
        for (const ten of tenPreset) {
          if (moi.some((g) => g.nguon === 'preset' && g.tenVieneu === ten)) continue
          const goc = `${TIEN_TO}p-${slugGiong(ten)}`
          let id = goc
          for (let n = 2; moi.some((g) => g.id === id); n++) id = `${goc}-${n}`
          moi.push({ id, ten: ten.normalize('NFC').trim(), moTa: '', nguon: 'preset', tenVieneu: ten, hien: false })
        }
        if (moi.length !== ds.length) await luu(moi)
      }),
  }
}
