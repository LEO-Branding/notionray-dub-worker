import { describe, expect, it } from 'vitest'
import { docKhoang, docThoiGianMs, ghiThoiGian } from './thoiGian.js'

describe('thoiGian', () => {
  it.each([
    ['00:04.2', 4200], ['00:04', 4000], ['1:02:03.5', 3723500], ['12:59', 779000],
    ['4.2', null], ['aa:bb', null], ['00:60', null], ['', null],
  ])('docThoiGianMs(%s) = %s', (s, ms) => expect(docThoiGianMs(s)).toBe(ms))
  it('ghiThoiGian làm tròn 1 chữ số, đổi sang h:mm:ss.d từ 60 phút', () => {
    expect(ghiThoiGian(0)).toBe('00:00.0')
    expect(ghiThoiGian(4249)).toBe('00:04.2')
    expect(ghiThoiGian(3_600_000)).toBe('1:00:00.0')
    expect(ghiThoiGian(3_723_500)).toBe('1:02:03.5')
  })
  it('docKhoang nhận – lẫn -, từ chối kết thúc ≤ bắt đầu', () => {
    expect(docKhoang('00:00.0–00:04.2')).toEqual({ batDauMs: 0, ketThucMs: 4200 })
    expect(docKhoang('00:00 - 00:04')).toEqual({ batDauMs: 0, ketThucMs: 4000 })
    expect(docKhoang('00:05–00:04')).toBeNull()
    expect(docKhoang('00:05')).toBeNull()
  })
})
