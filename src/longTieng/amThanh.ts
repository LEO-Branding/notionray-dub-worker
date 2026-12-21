import { execa } from 'execa'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

// A deliberately minimal shape (not `typeof execa`, which is an overloaded/generic call
// signature that's awkward to satisfy with plain test fakes) — only what this module needs.
export type ChayLenh = (file: string, args: readonly string[]) => Promise<{ stdout: string; stderr?: string }>

export interface FsClip {
  mkdir: (p: string, tuyChon: { recursive: true }) => Promise<unknown>
  writeFile: (p: string, du: Uint8Array) => Promise<void>
  rename: (tu: string, den: string) => Promise<void>
  rm: (p: string, tuyChon: { force: true }) => Promise<void>
}

const fsMacDinh: FsClip = { mkdir, writeFile, rename, rm }

// A hung ffmpeg would otherwise pin the single-task worker forever; 10 min is generous for any
// clip or concat this worker produces.
const TIMEOUT_MS = 600_000

async function chayMacDinh(file: string, args: readonly string[]): Promise<{ stdout: string; stderr?: string }> {
  return execa(file, args, { timeout: TIMEOUT_MS })
}

// Temp names are unique per call (pid + UUID): two writers of the same target — the same text in
// two rows, or two worker processes sharing a cache — must never truncate or delete each other's
// temp file, which with a fixed `<ra>.tmp` name could rename a half-written clip into the cache.
function tenTam(ra: string, duoi: string): string {
  return `${ra}.${process.pid}.${randomUUID()}.tmp.${duoi}`
}

export type DinhDangClip = 'aac' | 'wav'

// OpenAI's `aac` response is raw ADTS, for which ffprobe only ESTIMATES `format=duration`
// (measured +2–3 %), so every offset downstream would drift. Remuxing with `-c copy` into a real
// MP4 container costs no re-encode and gives an exact duration. VieNeu answers wav, and the
// concat demuxer needs every input to share codec and parameters (gomFile's `-xerror` turns its
// mismatch warning into a hard exit), so wav is re-encoded here with the same parameters
// gomFile/doiTocDo use. Either way the clip is written to a temp name and renamed last, so a kill
// mid-write can never leave a truncated file that `coTts` would later take for a cache hit.
export async function ghiClip(du: Uint8Array, dinhDang: DinhDangClip, ra: string, chay: ChayLenh = chayMacDinh, fs: FsClip = fsMacDinh): Promise<void> {
  const tmpVao = tenTam(ra, dinhDang)
  const tmpM4a = tenTam(ra, 'm4a')
  const maHoa = dinhDang === 'aac' ? ['-c', 'copy'] : ['-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000']
  await fs.mkdir(dirname(ra), { recursive: true })
  try {
    await fs.writeFile(tmpVao, du)
    await chay('ffmpeg', ['-y', '-i', tmpVao, ...maHoa, tmpM4a])
    await fs.rename(tmpM4a, ra)
  } catch (err) {
    await fs.rm(tmpM4a, { force: true })
    throw err
  } finally {
    await fs.rm(tmpVao, { force: true })
  }
}

// Bump when the cleanup filter changes: it is part of the cleaned clip's cache name, so new
// parameters re-clean from the raw provider clip without a new TTS call.
export const PHIEN_BAN_LAM_SACH = 3

// Every provider leaves its own lead-in/tail silence and its own loudness; both made rows sound
// late and uneven. The -50 dB threshold and 30 ms of kept lead come from the spec (§3.2);
// areverse lets the same "start" trim also cut the tail.
const CAT_LANG = 'silenceremove=start_periods=1:start_threshold=-50dB:start_silence=0.03'
const CAT_DAU_DUOI = `${CAT_LANG},areverse,${CAT_LANG},areverse`
// Single-pass (dynamic) loudnorm has no look-ahead for a short clip: on TTS lines under ~3 s it
// ATTENUATES instead of normalising (a -16 dB clip came out at -60 dB), so the voice alternated
// loud/quiet. Loudness is therefore measured in one pass (print_format=json) and applied as a
// plain linear gain in a second, which is deterministic for any clip length.
const MUC_TIEU_LUFS = -16
const DINH_TOI_DA_DBTP = -1.5
const DO_LOUDNORM = `loudnorm=I=${MUC_TIEU_LUFS}:TP=${DINH_TOI_DA_DBTP}:LRA=11:print_format=json`
// TTS lines peak near 0 dBFS, so capping the gain at the peak left most of them up to 4.5 dB under
// the target and neighbouring lines alternated loud/quiet. The full gain is applied and a limiter
// shaves the few peaks instead; `limit` is linear, and level=disabled stops it re-amplifying.
const GIOI_HAN = `alimiter=limit=${(10 ** (DINH_TOI_DA_DBTP / 20)).toFixed(3)}:attack=5:release=50:level=disabled`
// A clip that trims below this was (near-)silence to begin with; the raw clip is used instead.
const LAM_SACH_TOI_THIEU_MS = 100

// loudnorm prints its JSON report on stderr, after the regular log lines. Returns null for a
// silent clip (input_i is -inf), which has no loudness to normalise.
function docDoLoudnorm(stderr: string): number | null {
  const m = /\{[^{}]*"input_i"[^{}]*\}/.exec(stderr)
  if (m === null) throw new Error('loudnorm: không đọc được kết quả đo (thiếu JSON input_i)')
  const j = JSON.parse(m[0]) as { input_i?: string }
  const i = Number(j.input_i)
  if (j.input_i === undefined || j.input_i === '' || !Number.isFinite(i)) return null
  return i
}

// Returns false when the clip is silent, when the trimmed clip is under LAM_SACH_TOI_THIEU_MS, or
// when it has no samples at all (ffmpeg exits 0, ffprobe prints N/A). Nothing is written to `ra`
// then, so the cache never holds a "cleaned" file that is really the raw one; the caller uses `vao`.
export async function lamSachClip(
  vao: string,
  ra: string,
  chay: ChayLenh = chayMacDinh,
  doThoiLuong: (p: string) => Promise<number> = (p) => doThoiLuongMs(p, chay),
  fs: Pick<FsClip, 'rename' | 'rm'> = fsMacDinh,
): Promise<boolean> {
  const tmp = tenTam(ra, 'm4a')
  try {
    const dem = await chay('ffmpeg', ['-y', '-i', vao, '-af', `${CAT_DAU_DUOI},${DO_LOUDNORM}`, '-f', 'null', '-'])
    const doDuoc = docDoLoudnorm(dem.stderr ?? '')
    if (doDuoc === null) return false
    const gain = Math.round((MUC_TIEU_LUFS - doDuoc) * 100) / 100
    await chay('ffmpeg', ['-y', '-i', vao, '-af', `${CAT_DAU_DUOI},volume=${gain}dB,${GIOI_HAN}`, '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000', tmp])
    const durMs = await doThoiLuong(tmp).catch(() => 0)
    if (durMs < LAM_SACH_TOI_THIEU_MS) {
      await fs.rm(tmp, { force: true })
      return false
    }
    await fs.rename(tmp, ra)
    return true
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}

// Clauses are concatenated with the source pause before each one rendered as real silence
// (adelay on that clause), so the composed clip is one ordinary clip for the fit and the sprite.
export async function ghepMenhDe(
  phan: readonly { tep: string; batDauMs: number; durMs: number }[],
  ra: string,
  chay: ChayLenh = chayMacDinh,
  fs: Pick<FsClip, 'rename' | 'rm'> = fsMacDinh,
): Promise<void> {
  let ketThucTruoc = 0
  const tre = phan.map((p) => {
    const lang = Math.max(0, Math.round(p.batDauMs - ketThucTruoc))
    ketThucTruoc = p.batDauMs + p.durMs
    return lang
  })
  const loc = [
    ...phan.map((_, k) => `[${k}:a]adelay=${tre[k]}[d${k}]`),
    `${phan.map((_, k) => `[d${k}]`).join('')}concat=n=${phan.length}:v=0:a=1[ra]`,
  ].join(';')
  const tmp = tenTam(ra, 'm4a')
  try {
    await chay('ffmpeg', [
      '-y', ...phan.flatMap((p) => ['-i', p.tep]),
      '-filter_complex', loc,
      '-map', '[ra]',
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000',
      tmp,
    ])
    await fs.rename(tmp, ra)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}

const HE_SO_MIN = 0.5
const HE_SO_MAX = 2

export async function doThoiLuongMs(tep: string, chay: ChayLenh = chayMacDinh): Promise<number> {
  const { stdout } = await chay('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', tep])
  const raw = stdout.trim()
  const giay = Number(raw)
  // `Number('')` is 0, not NaN — an empty/whitespace stdout (ffprobe found no duration) must
  // not silently become a zero-length clip.
  if (raw === '' || !Number.isFinite(giay)) throw new Error(`ffprobe: không đọc được thời lượng của ${tep}`)
  return Math.round(giay * 1000)
}

// Encodes to a temp name and renames last, like ghiClip: the speed-adjusted clip lives in the
// cache too, and a kill mid-encode must not leave a truncated `<hash>-x<heSo>.m4a` that every
// later run would take for a hit.
export async function doiTocDo(vao: string, ra: string, heSo: number, chay: ChayLenh = chayMacDinh, fs: Pick<FsClip, 'rename' | 'rm'> = fsMacDinh): Promise<void> {
  // ffmpeg's atempo is a single-filter cap — outside this, callers must chain atempo twice
  // themselves; this module only ever needs the ≤1.5× speed-up the timing budget allows anyway.
  if (heSo < HE_SO_MIN || heSo > HE_SO_MAX) {
    throw new Error(`doiTocDo: heSo ${heSo} ngoài phạm vi atempo cho phép [${HE_SO_MIN}, ${HE_SO_MAX}]`)
  }
  const tmp = tenTam(ra, 'm4a')
  try {
    await chay('ffmpeg', [
      '-y', '-i', vao,
      '-filter:a', `atempo=${heSo}`,
      '-c:a', 'aac', '-b:a', '48k', '-ac', '1', '-ar', '24000',
      tmp,
    ])
    await fs.rename(tmp, ra)
  } catch (err) {
    await fs.rm(tmp, { force: true })
    throw err
  }
}
