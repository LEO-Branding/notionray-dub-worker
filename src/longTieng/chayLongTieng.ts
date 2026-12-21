import { createHash } from 'node:crypto'
import { access, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Tu } from '../phuDe/ytdlp.js'
import { docBangCuoi, type Doan } from '../bang.js'
import { LoiKhach, type AgentTask, type Khach, type KetQuaTask } from '../khach.js'
import { PHIEN_BAN_LAM_SACH } from './amThanh.js'
import { batDauMsSau, chiaDoan } from './chiaDoan.js'
import { khopThoiLuong, type DauVao } from './khopThoiLuong.js'
import { datMenhDe, tachMenhDe, type MenhDe } from './menhDe.js'
import { LoiTts, nhaCungCapTts } from './tts.js'
import { LoiGom, type Clip, type FileRa, type SegmentRa } from './gomFile.js'

const RE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
export const GIONG_OPENAI: ReadonlySet<string> = new Set([
  'alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'onyx', 'nova', 'sage', 'shimmer',
])

// A voice is one of OpenAI's fixed ten or a `local:` id the voice
// store still holds — which one decides the provider downstream (tts.ts taoKhachTtsTheoGiong).
// A local id the store lost (deleted after the task was queued) gets its own copy so the page
// says why, instead of the generic one.
export function kiemTraGiong(giong: unknown, coGiongLocal: (id: string) => boolean, khoHong?: () => string | null): { giong: string } | { thongBao: string } {
  if (typeof giong !== 'string') return { thongBao: 'Giọng không hợp lệ' }
  if (nhaCungCapTts(giong) === 'local') {
    // A corrupt store only turns local voices off; OpenAI tasks never reach this branch.
    if (khoHong?.() != null) return { thongBao: 'TTS local không dùng được — kho giọng giong.json bị hỏng, nhờ chủ máy kiểm tra tệp' }
    return coGiongLocal(giong) ? { giong } : { thongBao: 'Giọng local không có trong kho' }
  }
  // Also the answer for voices of a provider the worker does not support: the page must say the
  // voice is gone, never dub with another one.
  return GIONG_OPENAI.has(giong) ? { giong } : { thongBao: 'Giọng không hợp lệ hoặc đã ngừng hỗ trợ — chọn giọng OpenAI hoặc giọng local' }
}

export interface ChayLongTiengDeps {
  khach: Khach
  coGiongLocal: (id: string) => boolean
  khoHong?: () => string | null
  sinhTts: (doan: readonly Doan[], giong: string, videoId: string) => Promise<{ i: number; tep: string }[]>
  doThoiLuongMs: (tep: string) => Promise<number>
  doiTocDo: (vao: string, ra: string, heSo: number) => Promise<void>
  // Trims silence and normalises loudness of a raw TTS clip into `ra` (amThanh.lamSachClip);
  // false = the clip was (near-)silent, nothing written, use the raw clip.
  lamSach: (vao: string, ra: string) => Promise<boolean>
  // Composes clause clips, each starting at batDauMs, into one row clip `ra` (amThanh.ghepMenhDe).
  ghep: (phan: readonly { tep: string; batDauMs: number; durMs: number }[], ra: string) => Promise<void>
  // Source word timings for the clause split; null or absent means every row is dubbed whole.
  layTu?: (videoId: string) => Promise<readonly Tu[] | null>
  gomFile: (clips: readonly Clip[], thuMucTam: string) => Promise<{ files: FileRa[]; segments: SegmentRa[] }>
  docTep: (p: string) => Promise<Uint8Array>
  thuMucTam: string
  log: (s: string) => void
  coTep?: (p: string) => Promise<boolean>
  xoaTep?: (p: string) => Promise<void>
  now?: () => Date
}

interface ManifestFile { id: string; url: string; ms: number }
// phienBan 2: segments carry tocDoVideo and clips are cleaned / clause-composed (contract §2 of
// the dub-quality spec in NotionRay; absent means 1). phienBan 3: every `offset` is sample-exact
// in its sprite (gomFile); v2 sprites drift ~20 ms per clip, so NotionRay reuses only v3 and up.
const PHIEN_BAN_MANIFEST = 3
// Part of the composed clip's cache name, like PHIEN_BAN_LAM_SACH: bump when ghepMenhDe's filter
// or encoding changes, or stale composed clips keep being served.
const PHIEN_BAN_GHEP = 1
// 'ngung': no post this chunk, an earlier one was rejected for good.
const NHAN_TIEN_DO = { ok: 'ok', bo_qua: 'bỏ qua', tu_choi: 'từ chối', ngung: 'ngừng' } as const

// One table row on its way to a clip: its clauses (null = dubbed whole) and the positions of its
// TTS items in the flat list sent to sinhTts, one per clause.
interface DongLongTieng {
  dong: Doan
  menhDe: MenhDe[] | null
  viTri: number[]
}

interface Manifest {
  videoId: string
  giong: string
  taoLuc: string
  phienBan: number
  files: ManifestFile[]
  segments: SegmentRa[]
}

async function coTepMacDinh(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

function xoaTepMacDinh(p: string): Promise<void> {
  return rm(p, { force: true })
}

export async function chayLongTieng(task: AgentTask, d: ChayLongTiengDeps): Promise<KetQuaTask> {
  const videoId = task.duLieu?.['videoId']
  if (typeof videoId !== 'string' || !RE_VIDEO_ID.test(videoId)) {
    return { thongBao: 'Task thiếu videoId' }
  }
  const kiemTra = kiemTraGiong(task.duLieu?.['giong'], d.coGiongLocal, d.khoHong)
  if ('thongBao' in kiemTra) return kiemTra
  const giong = kiemTra.giong

  const coTep = d.coTep ?? coTepMacDinh
  const xoaTep = d.xoaTep ?? xoaTepMacDinh
  const now = d.now ?? (() => new Date())

  // Every clip probed here lives in the cache and is trusted on the next run by its mere
  // existence — a damaged one (ffprobe finds no duration) would fail every retry identically,
  // so it is deleted before the error goes up; the next run regenerates it.
  async function doThoiLuongClipCache(tep: string): Promise<number> {
    try {
      return await d.doThoiLuongMs(tep)
    } catch (err) {
      d.log(`clip cache hỏng, đã xoá để lần sau tạo lại: ${tep}`)
      await xoaTep(tep)
      throw err
    }
  }

  try {
    const { markdown } = await d.khach.docTrang(task.pageId, task.id)
    const doan = docBangCuoi(markdown, videoId)
    if (doan === null || doan.length === 0) {
      return { thongBao: 'Trang chưa có bảng phụ đề cho video này' }
    }
    d.log(`bảng phụ đề: ${doan.length} dòng`)

    // Clauses need the source word timings; without them every row is dubbed whole.
    const tuNgu = (await d.layTu?.(videoId)) ?? null
    // One TTS item per clause, or the row itself when it is not split (so sinhTts can still fall
    // back to `goc` on a blank `viet`). `i` is the item's position: clauses of one row would
    // otherwise share the row's `i`, and the results are mapped back by position below.
    const ttsVao: Doan[] = []
    const dongLongTieng: DongLongTieng[] = doan.map((dong) => {
      const tach = tuNgu === null ? [] : tachMenhDe(dong, tuNgu)
      const menhDe = tach.length > 1 ? tach : null
      const phan = menhDe === null ? [dong] : menhDe.map((m) => ({ ...dong, viet: m.text }))
      const viTri = phan.map((p) => ttsVao.push({ ...p, i: ttsVao.length }) - 1)
      return { dong, menhDe, viTri }
    })
    const soDongTach = dongLongTieng.filter((x) => x.menhDe !== null).length
    d.log(`mệnh đề: ${tuNgu === null ? 'không có word timing, đọc cả dòng' : `${soDongTach}/${doan.length} dòng tách, ${ttsVao.length} đoạn tts`}`)

    // Memoised per raw clip, so rows sharing a text clean it once. The cleaned clip is cached
    // beside the raw one; a (near-)silent clip has no cleaned version and is used raw.
    const daLamSach = new Map<string, Promise<string>>()
    function lamSach(tep: string): Promise<string> {
      let p = daLamSach.get(tep)
      if (p === undefined) {
        const ra = `${tep.replace(/\.m4a$/, '')}-s${PHIEN_BAN_LAM_SACH}.m4a`
        p = (async () => {
          if (await coTep(ra)) return ra
          if (await d.lamSach(tep, ra)) return ra
          d.log(`làm sạch: ${tep} gần như im lặng — giữ clip gốc`)
          return tep
        })()
        daLamSach.set(tep, p)
      }
      return p
    }

    // taoLuc is fixed per task so every cumulative manifest the page sees describes the same dub.
    const taoLuc = now().toISOString()
    const files: ManifestFile[] = []
    const segments: SegmentRa[] = []
    const cacDoan = chiaDoan(doan)
    // The previous chunk's last row that khopThoiLuong actually fitted: rows sinhTts skipped never
    // reach it, so the next chunk resumes from the real playhead, not from a row with no clip.
    let truoc: { playStart: number; playDur: number } | undefined
    let coTts = false
    let lyBoQuaCuoi: string | null = null
    let ngungTienDo = false
    let tuDong = 0

    for (let k = 0; k < cacDoan.length; k++) {
      const dongDoan = cacDoan[k] as Doan[]
      const dongCuaDoan = dongLongTieng.slice(tuDong, tuDong + dongDoan.length)
      const ttsLo = (dongCuaDoan[0] as DongLongTieng).viTri[0] as number
      const ttsHi = ((dongCuaDoan[dongCuaDoan.length - 1] as DongLongTieng).viTri.at(-1) as number) + 1
      const ttsDoan = ttsVao.slice(ttsLo, ttsHi)

      const t0 = Date.now()
      const ttsKetQua = await d.sinhTts(ttsDoan, giong, videoId)
      const msTts = Date.now() - t0
      // `gộp` starts here: clean, compose, fit, speed-up and the sprite merge all happen after TTS.
      const t1 = Date.now()
      if (ttsKetQua.length > 0) coTts = true

      const tepTheoViTri = new Map<number, string>()
      for (const item of ttsKetQua) {
        if (item.i < ttsLo || item.i >= ttsHi || ttsVao[item.i] === undefined) throw new Error(`sinhTts trả về i=${item.i} không khớp bảng phụ đề`)
        tepTheoViTri.set(item.i, await lamSach(item.tep))
      }

      // amMs is measured row by row in table order — khopThoiLuong requires ascending order. A row
      // sinhTts skipped (both cells blank) has no clip and drops out of the dub.
      const dauVao: DauVao[] = []
      const tepTheoI = new Map<number, string>()
      for (const { dong, menhDe, viTri } of dongCuaDoan) {
        const teps = viTri.flatMap((pos) => {
          const t = tepTheoViTri.get(pos)
          return t === undefined ? [] : [t]
        })
        if (teps.length < viTri.length) {
          // Clause text is never blank, so only a whole row can be skipped; anything else is a gap.
          if (menhDe !== null) d.log(`mệnh đề: dòng ${dong.i} thiếu clip mệnh đề — bỏ dòng`)
          continue
        }
        let tep: string
        if (menhDe === null) {
          tep = teps[0] as string
        } else {
          const durMs: number[] = []
          for (const t of teps) durMs.push(await doThoiLuongClipCache(t))
          const batDau = datMenhDe(menhDe.map((m) => m.lechMs), durMs)
          const phan = teps.map((t, j) => ({ tep: t, batDauMs: batDau[j] as number, durMs: durMs[j] as number }))
          const hash = createHash('sha256').update(JSON.stringify({ phienBan: PHIEN_BAN_GHEP, phan }), 'utf8').digest('hex')
          tep = join(dirname(teps[0] as string), `ghep-${hash}.m4a`)
          if (!(await coTep(tep))) await d.ghep(phan, tep)
        }
        const amMs = await doThoiLuongClipCache(tep)
        tepTheoI.set(dong.i, tep)
        dauVao.push({ i: dong.i, batDauMs: dong.batDauMs, ketThucMs: dong.ketThucMs, amMs })
      }
      tuDong += dongDoan.length
      if (dauVao.length === 0) {
        d.log(`đoạn ${k + 1}/${cacDoan.length}: ${dongDoan.length} dòng, không có dòng nào để đọc — bỏ qua`)
        continue
      }
      const dauRa = khopThoiLuong(dauVao, { truoc, batDauMsSau: batDauMsSau(doan, tuDong) })
      const cuoi = dauRa[dauRa.length - 1] as (typeof dauRa)[number]
      truoc = { playStart: cuoi.playStart, playDur: cuoi.playDur }

      const amMsTheoI = new Map(dauVao.map((v) => [v.i, v.amMs]))
      const batDauMsTheoI = new Map(dauVao.map((v) => [v.i, v.batDauMs]))

      // dauRa is already ascending by playStart (khopThoiLuong's contract) and carries the same
      // `i` set as dauVao, so building clips in this order needs no extra sort pass.
      const clips: Clip[] = []
      for (const r of dauRa) {
        const tep = tepTheoI.get(r.i) as string
        const amMs = amMsTheoI.get(r.i) as number
        let ra: string
        let durMs: number
        if (r.heSo !== 1) {
          ra = `${tep.replace(/\.m4a$/, '')}-x${r.heSo}.m4a`
          if (!(await coTep(ra))) {
            await d.doiTocDo(tep, ra, r.heSo)
          }
          durMs = await doThoiLuongClipCache(ra)
        } else {
          ra = tep
          durMs = amMs
        }
        clips.push({ i: r.i, tep: ra, durMs, playStart: r.playStart, playDur: r.playDur, batDauMs: batDauMsTheoI.get(r.i) as number, heSo: r.heSo, tocDoVideo: r.tocDoVideo })
      }

      const goiGom = await d.gomFile(clips, d.thuMucTam)
      const msGom = Date.now() - t1

      // File names and segment.file indexes are cumulative: the page sees one growing list.
      const soFileTruoc = files.length
      const t2 = Date.now()
      let tongBytes = 0
      for (let f = 0; f < goiGom.files.length; f++) {
        const tepRa = goiGom.files[f] as FileRa
        const bytes = await d.docTep(tepRa.tep)
        tongBytes += bytes.byteLength
        const { id, url } = await d.khach.taiFile(`${videoId}-${soFileTruoc + f + 1}.m4a`, bytes, 'audio/mp4', task.id)
        files.push({ id, url, ms: tepRa.ms })
      }
      const msTai = Date.now() - t2
      for (const s of goiGom.segments) segments.push({ ...s, file: s.file + soFileTruoc })
      const soTangToc = dauRa.filter((r) => r.heSo > 1).length

      // A snapshot, not the live arrays: later chunks keep appending to them.
      const t3 = Date.now()
      let ketQuaTienDo: 'ok' | 'bo_qua' | 'tu_choi' | 'ngung' = 'ngung'
      // A rejection stops the posts only: the task may have been swept to `loi` past its TTL, and
      // /xong still accepts that task, so the dub itself must run to the end.
      if (!ngungTienDo) {
        let ly = null as string | null
        ketQuaTienDo = await d.khach.tienDo(
          task.id,
          { videoId, giong, taoLuc, phienBan: PHIEN_BAN_MANIFEST, files: [...files], segments: [...segments] },
          (x) => {
            ly = x
          },
        )
        if (ketQuaTienDo === 'tu_choi') {
          ngungTienDo = true
          d.log(`tiến độ: server từ chối (${ly}) — ngừng gửi tiến độ, vẫn lồng tiếng tới hết`)
        } else if (ketQuaTienDo === 'bo_qua' && ly !== null) {
          if (ly !== lyBoQuaCuoi) d.log(`tiến độ: server không nhận (${ly}) — tiếp tục`)
          lyBoQuaCuoi = ly
        } else if (ketQuaTienDo === 'ok') {
          // A success re-arms the reason dedupe, so a later failure is reported again.
          lyBoQuaCuoi = null
        }
      }
      // Logged after the post so `tiến độ` is the time to first publish for chunk 1.
      d.log(`đoạn ${k + 1}/${cacDoan.length}: ${dongDoan.length} dòng, tts ${msTts}ms, gộp ${msGom}ms, tải ${msTai}ms, tăng tốc ${soTangToc}/${dauRa.length}, ${tongBytes} byte, tiến độ ${Date.now() - t3}ms ${NHAN_TIEN_DO[ketQuaTienDo]}`)
    }
    if (!coTts) return { thongBao: 'Bảng phụ đề không có dòng nào có nội dung để đọc' }

    const manifest: Manifest = { videoId, giong, taoLuc, phienBan: PHIEN_BAN_MANIFEST, files, segments }

    return { markdown: '## Lồng tiếng\n\n```dubtrack\n' + JSON.stringify(manifest) + '\n```\n' }
  } catch (err) {
    if (err instanceof LoiTts || err instanceof LoiGom) return { thongBao: err.message }
    if (err instanceof LoiKhach) {
      // The server answers 413 for two different reasons; sprites are capped at 9 MiB and nothing
      // is ever deleted, so in practice it is the per-account storage quota, not the size cap.
      if (err.status === 413) {
        if (err.ma === 'quota-exceeded') return { thongBao: 'Hết hạn mức lưu trữ tệp (413 quota-exceeded) — báo quản trị' }
        return { thongBao: `Tệp âm bị từ chối (413 ${err.ma ?? 'too-large'}) — báo quản trị` }
      }
      return { thongBao: err.message }
    }
    throw err
  }
}
