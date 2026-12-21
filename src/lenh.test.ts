import { describe, expect, it, vi } from 'vitest'
import { chayLenh, chayLenhNem, dichKetQuaExeca, EXIT_TIMEOUT, LoiLenh } from './lenh.js'

// Real child processes (node itself) — the wrapper's whole job is translating execa's result
// shape, which a fake execa would only mirror back.
describe('chayLenh', () => {
  it('exit 0 → stdout, stderr rỗng, exitCode 0', async () => {
    const r = await chayLenh(process.execPath, ['-e', 'process.stdout.write("ok")'])
    expect(r).toEqual({ stdout: 'ok', stderr: '', exitCode: 0 })
  })

  it('exit khác 0 → không ném, giữ exitCode và stderr', async () => {
    const r = await chayLenh(process.execPath, ['-e', 'process.stderr.write("boom"); process.exit(3)'])
    expect(r).toEqual({ stdout: '', stderr: 'boom', exitCode: 3 })
  })

  it('binary không tồn tại → exitCode 1, stderr không rỗng và KHÔNG chứa argv', async () => {
    const log = vi.fn()
    const r = await chayLenh('dub-worker-khong-ton-tai-abc', ['--cookies', '/secret/dir/cookies.txt'], undefined, log)
    expect(r.exitCode).toBe(1)
    expect(r.stderr).not.toBe('')
    expect(r.stderr).not.toContain('/secret/dir')
  })
})

// Windows spawns through cmd.exe (its own "not recognized" stderr, never ENOENT), so the spawn
// failure branch is pinned on a fabricated execa result rather than a real child.
describe('dichKetQuaExeca', () => {
  it('ENOENT (stderr rỗng, failed) → stderr là câu cố định không chứa argv, argv chỉ vào log', () => {
    const log = vi.fn()
    const r = dichKetQuaExeca('yt-dlp', {
      stdout: '', stderr: '', failed: true, timedOut: false, code: 'ENOENT',
      shortMessage: 'Command failed with ENOENT: yt-dlp --cookies /secret/dir/cookies.txt\nspawn yt-dlp ENOENT',
    }, 1000, log)
    expect(r).toEqual({ stdout: '', stderr: 'yt-dlp không chạy được (không tìm thấy trên PATH?)', exitCode: 1 })
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]?.[0]).toContain('/secret/dir/cookies.txt')
  })

  it('failed với stderr rỗng nhưng không phải ENOENT → câu cố định không có gợi ý PATH', () => {
    const log = vi.fn()
    const r = dichKetQuaExeca('ffmpeg', { stdout: '', stderr: '', failed: true, timedOut: false, code: 'EACCES', shortMessage: 'x' }, 1000, log)
    expect(r.stderr).toBe('ffmpeg không chạy được')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('có stderr thật → giữ nguyên, không log', () => {
    const log = vi.fn()
    const r = dichKetQuaExeca('ffmpeg', { stdout: '', stderr: 'bad input', exitCode: 1, failed: true, timedOut: false }, 1000, log)
    expect(r).toEqual({ stdout: '', stderr: 'bad input', exitCode: 1 })
    expect(log).not.toHaveBeenCalled()
  })

  it('quá timeout → exitCode 124, stderr nêu số giây', async () => {
    const r = await chayLenh(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], 300)
    expect(r.exitCode).toBe(EXIT_TIMEOUT)
    expect(r.stderr).toBe(`${process.execPath} quá 0.3 s`)
  })
})

describe('chayLenhNem', () => {
  it('exitCode 0 → trả { stdout, stderr } (ffmpeg loudnorm in kết quả đo ở stderr)', async () => {
    const chay = chayLenhNem(vi.fn(async () => ({ stdout: '1.0', stderr: 'log', exitCode: 0 })))
    await expect(chay('ffprobe', ['x'])).resolves.toEqual({ stdout: '1.0', stderr: 'log' })
  })

  it('exitCode khác 0 → ném LoiLenh có shortMessage + stderr như execa', async () => {
    const chay = chayLenhNem(vi.fn(async () => ({ stdout: '', stderr: 'bad input', exitCode: 1 })))
    await expect(chay('ffmpeg', ['-i', 'a'])).rejects.toMatchObject({
      constructor: LoiLenh,
      shortMessage: 'ffmpeg exit 1: ffmpeg -i a',
      stderr: 'bad input',
    })
  })
})
