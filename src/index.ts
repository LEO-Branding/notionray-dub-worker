import { config as docDotenv } from 'dotenv'
import { access, copyFile, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { taoCache } from './cache/tepCache.js'
import { docCauHinh, type CauHinh } from './cauHinh.js'
import { taoKhachChatTheoCauHinh } from './dich/khachChat.js'
import { dichTatCa, type KhachChat } from './dich/openai.js'
import { laLoaiTask, taoKhach, type AgentTask, type Khach, type KetQuaTask, type LoaiTask } from './khach.js'
import { chayLenh, chayLenhNem, type ChayLenhTho } from './lenh.js'
import { doThoiLuongMs, doiTocDo, ghepMenhDe, ghiClip, lamSachClip } from './longTieng/amThanh.js'
import { chayLongTieng } from './longTieng/chayLongTieng.js'
import { gomFile } from './longTieng/gomFile.js'
import { MODEL_VIENEU, taoKhachTtsLocal } from './longTieng/ttsLocal.js'
import { nhaCungCapTts, sinhTts, taoKhachTtsOpenai, taoKhachTtsTheoGiong, type KhachTts, type NhaCungCapTts } from './longTieng/tts.js'
import { chayPhuDe } from './phuDe/chayPhuDe.js'
import { layTuChoLongTieng } from './phuDe/khoPhuDe.js'
import { layPhuDe } from './phuDe/ytdlp.js'
import { dinhDangTien, uocLongTieng, uocPhuDe } from './tinhTien.js'
import { chayMai } from './vong.js'
import { taoDongBoGiong } from './giong/dongBoGiong.js'
import { taoKhoGiong } from './giong/khoGiong.js'
import { taoMayChuClone } from './trangClone/mayChu.js'

export interface UngDungDeps {
  khach: Khach
  khachChat: KhachChat
  khachTtsOpenai: KhachTts
  khachTtsLocal: KhachTts
  coGiongLocal: (id: string) => boolean
  khoHong?: () => string | null
  chayLenh: ChayLenhTho
  log: (s: string) => void
  thuMucTamGoc?: string
}

export interface UngDung {
  chay: (task: AgentTask) => Promise<KetQuaTask>
}

// Cache-key model slot per provider; OpenAI is absent because its slot follows OPENAI_TTS_MODEL.
const MODEL_CACHE: Partial<Record<NhaCungCapTts, string>> = { local: MODEL_VIENEU }

function log(s: string): void {
  console.log(`${new Date().toISOString()} ${s}`)
}

async function docTepVanBan(p: string): Promise<string | null> {
  try {
    return await readFile(p, 'utf8')
  } catch (err) {
    if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

async function coTep(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

// Everything between the poll loop and the two handlers — wiring, per-task temp dir, cost line —
// with every process boundary (HTTP, OpenAI, child processes) injectable so the wiring itself
// can be exercised end-to-end without network or real ffmpeg.
export function taoUngDung(cauHinh: CauHinh, deps: UngDungDeps): UngDung {
  const cache = taoCache(cauHinh.cacheDir)
  const chayFfmpeg = chayLenhNem(deps.chayLenh)
  const khachTts = taoKhachTtsTheoGiong({ openai: deps.khachTtsOpenai, local: deps.khachTtsLocal })
  const thuMucTamGoc = deps.thuMucTamGoc ?? tmpdir()

  // yt-dlp rewrites the cookie jar when it exits. Handing it a copy inside the per-task temp dir
  // keeps that write off the user's export — and off the read-only compose mount, where the
  // re-save would fail the whole run after the captions were already fetched.
  // A file that vanished after startup downgrades to "no cookies", same as a missing file at
  // startup does — anything else (EACCES, EIO) is a real problem and still fails the task.
  async function saoChepCookies(thuMucTam: string): Promise<string | null> {
    if (cauHinh.cookiesPath === null) return null
    const ban = join(thuMucTam, 'cookies.txt')
    try {
      await copyFile(cauHinh.cookiesPath, ban)
    } catch (err) {
      if (!(err instanceof Error && (err as NodeJS.ErrnoException).code === 'ENOENT')) throw err
      deps.log('cookies không còn — chạy không cookie')
      return null
    }
    return ban
  }

  // Both handlers own a per-task temp dir; mkdtemp sits inside the try so its failure (EACCES,
  // ENOSPC on the temp root) takes the same cleanup path as anything thrown after it.
  async function voiThuMucTam<T>(viec: (thuMucTam: string) => Promise<T>): Promise<T> {
    let thuMucTam: string | null = null
    try {
      thuMucTam = await mkdtemp(join(thuMucTamGoc, 'dub-worker-'))
      return await viec(thuMucTam)
    } finally {
      // A cleanup failure (EBUSY on Windows while ffmpeg still holds a handle) must not replace a
      // result that was already produced — the temp dir is disposable, the task's outcome is not.
      if (thuMucTam !== null) {
        try {
          await rm(thuMucTam, { recursive: true, force: true })
        } catch (err) {
          deps.log(`không xoá được thư mục tạm ${thuMucTam}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
  }

  function chayPhuDeTask(task: AgentTask): Promise<KetQuaTask> {
    return voiThuMucTam(async (thuMucTam) => {
      const cookiesPath = await saoChepCookies(thuMucTam)
      return await chayPhuDe(task, {
        cache,
        layPhuDe: (videoId) =>
          layPhuDe(videoId, {
            cookiesPath,
            chay: deps.chayLenh,
            thuMucTam,
            docTep: docTepVanBan,
            lietKe: readdir,
            log: deps.log,
          }),
        dich: (cau, nguCanh) => dichTatCa(cau, deps.khachChat, undefined, undefined, deps.log, nguCanh),
        log: deps.log,
        chatModel: cauHinh.chatModel,
      })
    })
  }

  function chayLongTiengTask(task: AgentTask): Promise<KetQuaTask> {
    return voiThuMucTam(async (thuMucTam) =>
      chayLongTieng(task, {
        khach: deps.khach,
        coGiongLocal: deps.coGiongLocal,
        khoHong: deps.khoHong,
        sinhTts: (doan, giong, videoId) => {
          // Local clips carry the VieNeu model id in the cache key's "model" slot: with
          // OPENAI_TTS_MODEL there instead, changing that env var would invalidate (and mislabel)
          // every local clip. `giong` alone already keeps the two apart.
          const model = MODEL_CACHE[nhaCungCapTts(giong)] ?? cauHinh.ttsModel
          return sinhTts(doan, giong, {
            cache,
            videoId,
            model,
            khach: khachTts,
            ghiTep: (p, du, dinhDang) => ghiClip(du, dinhDang, p, chayFfmpeg),
            log: deps.log,
          })
        },
        doThoiLuongMs: (tep) => doThoiLuongMs(tep, chayFfmpeg),
        doiTocDo: (vao, ra, heSo) => doiTocDo(vao, ra, heSo, chayFfmpeg),
        lamSach: (vao, ra) => lamSachClip(vao, ra, chayFfmpeg),
        ghep: (phan, ra) => ghepMenhDe(phan, ra, chayFfmpeg),
        layTu: async (videoId) =>
          layTuChoLongTieng(videoId, {
            cache,
            layPhuDe: async (id) =>
              layPhuDe(id, {
                cookiesPath: await saoChepCookies(thuMucTam),
                chay: deps.chayLenh,
                thuMucTam,
                docTep: docTepVanBan,
                lietKe: readdir,
                log: deps.log,
              }),
            log: deps.log,
          }),
        gomFile: (clips, thuMucTamCon) =>
          gomFile(clips, { thuMucTam: thuMucTamCon, chay: chayFfmpeg, kichThuocTep: async (p) => (await stat(p)).size }),
        docTep: (p) => readFile(p),
        thuMucTam,
        log: deps.log,
      }),
    )
  }

  const dispatch: Record<LoaiTask, (task: AgentTask) => Promise<KetQuaTask>> = {
    phu_de: chayPhuDeTask,
    long_tieng: chayLongTiengTask,
  }

  async function chay(task: AgentTask): Promise<KetQuaTask> {
    if (!laLoaiTask(task.loai)) throw new Error(`Không có handler cho loại task: ${task.loai}`)
    const ketQua = await dispatch[task.loai](task)
    if ('markdown' in ketQua) {
      const videoId = typeof task.duLieu?.['videoId'] === 'string' ? task.duLieu['videoId'] : task.id
      // markdown.length is only a stand-in for the billable char count: it overstates the
      // phu_de source by ~3× (table syntax + both languages) and for long_tieng the manifest size
      // is unrelated to the TTS input — see README "Cost". An advisory `[tien]` line, nothing more.
      const giong = typeof task.duLieu?.['giong'] === 'string' ? task.duLieu['giong'] : ''
      const usd = task.loai === 'long_tieng' ? uocLongTieng(ketQua.markdown.length, giong) : uocPhuDe(ketQua.markdown.length, cauHinh.chatModel)
      deps.log(`[tien] ${task.loai} ${videoId} ≈ ${dinhDangTien(usd)}`)
    }
    return ketQua
  }

  return { chay }
}

async function main(): Promise<void> {
  // dotenv 18 prints a banner on load; the startup line below already states what was read.
  docDotenv({ quiet: true })
  const cauHinhTho = docCauHinh(process.env)

  // The startup check only decides the `cookies=yes|no` line below and nulls a path that never
  // existed; a file that vanishes later is caught per task in saoChepCookies.
  const cookiesPath = cauHinhTho.cookiesPath !== null && (await coTep(cauHinhTho.cookiesPath)) ? cauHinhTho.cookiesPath : null
  const cauHinh: CauHinh = { ...cauHinhTho, cookiesPath }

  // A corrupt giong.json only disables local voices (the store locks itself read-only so the file
  // stays intact); OpenAI dubbing must keep working.
  const kho = taoKhoGiong({ thuMuc: cauHinh.giongDir })
  await kho.nap()
  const khoHong = kho.hong()
  if (khoHong !== null) log(`LỖI ${khoHong} — giọng local TẮT, tệp giữ nguyên để kiểm tra; giọng OpenAI vẫn chạy`)

  const khach = taoKhach({ notionUrl: cauHinh.notionUrl, notionKey: cauHinh.notionKey })
  const dongBo = taoDongBoGiong({ kho, khach, url: cauHinh.localTtsUrl, key: cauHinh.localTtsKey, docClip: (p) => readFile(p), log })
  const ungDung = taoUngDung(cauHinh, {
    khach,
    khachChat: taoKhachChatTheoCauHinh(cauHinh),
    khachTtsOpenai: taoKhachTtsOpenai(cauHinh.openaiKey, cauHinh.ttsModel),
    khachTtsLocal: taoKhachTtsLocal({ url: cauHinh.localTtsUrl, key: cauHinh.localTtsKey, tenVieneu: kho.tenVieneu, napLaiGiong: dongBo.napVaoVieneu }),
    coGiongLocal: (id) => kho.tim(id) !== null,
    khoHong: kho.hong,
    chayLenh: (cmd, args) => chayLenh(cmd, args, undefined, log),
    log,
  })

  log(
    `dub-worker khởi động — notionUrl=${cauHinh.notionUrl} dich=${cauHinh.dichNhaCungCap} chatModel=${cauHinh.chatModel} ` +
      `ttsModel=${cauHinh.ttsModel} local=${kho.hien().length}-giong cacheDir=${cauHinh.cacheDir} cookies=${cookiesPath !== null ? 'yes' : 'no'} ` +
      `pollMs=${cauHinh.pollMs}`,
  )

  let dungLai = false
  process.on('SIGINT', () => {
    dungLai = true
  })
  process.on('SIGTERM', () => {
    dungLai = true
  })

  // Loopback-only on the host (compose publishes it on 127.0.0.1); a taken port must not stop dubbing.
  const mayChuClone = taoMayChuClone({
    kho,
    dongBo,
    url: cauHinh.localTtsUrl,
    key: cauHinh.localTtsKey,
    doThoiLuongMs: (tep) => doThoiLuongMs(tep, chayLenhNem(chayLenh)),
    thuMucTam: join(tmpdir(), 'dub-worker-clone'),
  })
  mayChuClone.on('error', (err) => log(`trang clone không chạy được trên cổng ${cauHinh.clonePort}: ${err.message}`))
  mayChuClone.listen(cauHinh.clonePort, cauHinh.cloneHost, () => log(`trang clone: http://${cauHinh.cloneHost}:${cauHinh.clonePort}`))

  // Not awaited: the worker polls tasks even while VieNeu is down; the sync retries by itself.
  const dungDongBo = dongBo.batDau()
  try {
    await chayMai({
      khach,
      chay: ungDung.chay,
      log,
      pollMs: cauHinh.pollMs,
      nguDe: (ms) => new Promise((giaiQuyet) => setTimeout(giaiQuyet, ms)),
      dungKhi: () => dungLai,
    })
  } finally {
    dungDongBo()
    mayChuClone.close()
    mayChuClone.closeAllConnections()
  }
}

// Only start the loop when this file is the entry point — importing it (the wiring smoke test)
// must stay side-effect free.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
