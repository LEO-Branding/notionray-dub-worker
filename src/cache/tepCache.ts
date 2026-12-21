import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

// `kiem` is the shape check for the slot: a file that is valid JSON but not what the caller
// expects (an older format, a stray `{}`) is treated exactly like a corrupt one — deleted, so
// the next run rebuilds it — instead of being handed back as `T` and crashing every run.
export interface Cache {
  docJson<T>(videoId: string, ten: 'captions' | 'translation', kiem: (u: unknown) => u is T): Promise<T | null>
  ghiJson(videoId: string, ten: 'captions' | 'translation', v: unknown): Promise<void>
  duongTts(videoId: string, hash: string): string
  coTts(videoId: string, hash: string): Promise<boolean>
}

// YouTube video ids are exactly this alphabet/length; anything else is rejected before it reaches a path.
const RE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const RE_HASH = /^[0-9a-f]{64}$/

function kiemVideoId(videoId: string): void {
  if (!RE_VIDEO_ID.test(videoId)) throw new Error(`videoId không hợp lệ: ${videoId}`)
}

function kiemHash(hash: string): void {
  if (!RE_HASH.test(hash)) throw new Error(`hash không hợp lệ: ${hash}`)
}

function laThieuTep(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === 'ENOENT'
}

export function taoCache(goc: string): Cache {
  function duongJson(videoId: string, ten: 'captions' | 'translation'): string {
    kiemVideoId(videoId)
    return join(goc, videoId, `${ten}.json`)
  }

  function duongTts(videoId: string, hash: string): string {
    kiemVideoId(videoId)
    kiemHash(hash)
    return join(goc, videoId, 'tts', `${hash}.m4a`)
  }

  async function docJson<T>(videoId: string, ten: 'captions' | 'translation', kiem: (u: unknown) => u is T): Promise<T | null> {
    const duong = duongJson(videoId, ten)
    let tho: string
    try {
      tho = await readFile(duong, 'utf8')
    } catch (err) {
      if (laThieuTep(err)) return null
      throw err
    }
    let du: unknown
    try {
      du = JSON.parse(tho)
    } catch {
      du = undefined
    }
    if (du !== undefined && kiem(du)) return du
    // Corrupt or wrong-shape entry — delete so the next run writes a clean file instead of failing forever.
    await rm(duong, { force: true })
    return null
  }

  async function ghiJson(videoId: string, ten: 'captions' | 'translation', v: unknown): Promise<void> {
    const duong = duongJson(videoId, ten)
    await mkdir(dirname(duong), { recursive: true })
    // Write-then-rename: a crash mid-write leaves only the .tmp file, never a half-written .json
    // that would look corrupt (and get deleted) on the next read.
    const tmp = `${duong}.tmp`
    await writeFile(tmp, JSON.stringify(v), 'utf8')
    await rename(tmp, duong)
  }

  // A zero-byte clip is not a hit: ghiClip renames last so it should never exist, but if it
  // does (disk full at the wrong moment) it must be regenerated, not reused forever.
  async function coTts(videoId: string, hash: string): Promise<boolean> {
    const duong = duongTts(videoId, hash)
    try {
      return (await stat(duong)).size > 0
    } catch (err) {
      if (laThieuTep(err)) return false
      throw err
    }
  }

  return { docJson, ghiJson, duongTts, coTts }
}

export function hashTts(model: string, giong: string, text: string): string {
  return createHash('sha256').update(`${model}\u0000${giong}\u0000${text}`, 'utf8').digest('hex')
}
