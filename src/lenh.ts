import { execa } from 'execa'
import type { ChayLenh } from './longTieng/amThanh.js'

export interface KetQuaLenh {
  stdout: string
  stderr: string
  exitCode: number
}

// Non-throwing shape: a failed run is data (exit code + stderr), so layPhuDe can turn it into a
// page message instead of an unhandled throw.
export type ChayLenhTho = (cmd: string, args: readonly string[]) => Promise<KetQuaLenh>

// Same exit code `timeout(1)` uses, so a log reader recognises it without reading stderr.
export const EXIT_TIMEOUT = 124

// yt-dlp only downloads a few KB of captions; anything longer is YouTube stalling. ffmpeg/ffprobe
// may legitimately chew on a long concat, hence the wider default.
const TIMEOUT_THEO_LENH_MS: Record<string, number> = { 'yt-dlp': 180_000 }
const TIMEOUT_MAC_DINH_MS = 600_000

// The subset of execa's result this module reads — named so the mapping below can be exercised
// with a fabricated spawn failure (Windows spawns through cmd.exe and never produces ENOENT).
export interface KetQuaExeca {
  stdout: string
  stderr: string
  exitCode?: number
  failed: boolean
  timedOut: boolean
  code?: string
  shortMessage?: string
}

// A spawn failure (ENOENT, EACCES) yields no stderr at all. Callers forward stderr to the page,
// and execa's shortMessage carries the full argv (e.g. `--cookies <path>`) — so the page gets a
// fixed line and the argv only goes to the log.
export function dichKetQuaExeca(cmd: string, r: KetQuaExeca, timeoutMs: number, log: (s: string) => void): KetQuaLenh {
  if (r.timedOut) return { stdout: r.stdout, stderr: `${cmd} quá ${timeoutMs / 1000} s`, exitCode: EXIT_TIMEOUT }
  let stderr = r.stderr
  if (stderr === '' && r.failed) {
    stderr = `${cmd} không chạy được${r.code === 'ENOENT' ? ' (không tìm thấy trên PATH?)' : ''}`
    log(`${cmd} không chạy được: ${r.shortMessage ?? r.code ?? 'không rõ lý do'}`)
  }
  return { stdout: r.stdout, stderr, exitCode: r.exitCode ?? 1 }
}

export async function chayLenh(
  cmd: string,
  args: readonly string[],
  timeoutMs = TIMEOUT_THEO_LENH_MS[cmd] ?? TIMEOUT_MAC_DINH_MS,
  log: (s: string) => void = console.error,
): Promise<KetQuaLenh> {
  const r = await execa(cmd, args, { reject: false, timeout: timeoutMs })
  return dichKetQuaExeca(cmd, r, timeoutMs, log)
}

// Mirrors execa's error shape (`shortMessage` + `stderr`) so vong.ts maps it like a raw execa
// throw: fixed page message, details only in the worker log.
export class LoiLenh extends Error {
  readonly shortMessage: string
  readonly stderr: string
  constructor(cmd: string, args: readonly string[], r: KetQuaLenh) {
    const shortMessage = `${cmd} exit ${r.exitCode}: ${cmd} ${args.join(' ')}`
    super(`${shortMessage}\n${r.stderr}`)
    this.name = 'LoiLenh'
    this.shortMessage = shortMessage
    this.stderr = r.stderr
  }
}

// amThanh/gomFile expect a `chay` that throws on failure; this adapts the non-throwing runner so
// one injectable dependency covers every child process the worker spawns.
export function chayLenhNem(chay: ChayLenhTho): ChayLenh {
  return async (file, args) => {
    const r = await chay(file, args)
    if (r.exitCode !== 0) throw new LoiLenh(file, args, r)
    return { stdout: r.stdout, stderr: r.stderr }
  }
}
