import { describe, expect, it } from 'vitest'
import type { Doan } from '../bang.js'
import { batDauMsSau, chiaDoan } from './chiaDoan.js'

function dong(i: number, giay: number, goc = `g${i}`, viet = `v${i}`): Doan {
  return { i, batDauMs: giay * 1000, ketThucMs: giay * 1000 + 1000, goc, viet }
}

describe('chiaDoan', () => {
  it('bảng rỗng cho []', () => {
    expect(chiaDoan([])).toEqual([])
  })

  it('2 dòng là một đoạn', () => {
    const d = [dong(0, 0), dong(1, 5)]
    expect(chiaDoan(d)).toEqual([d])
  })

  it('đoạn đầu cắt ở 30 s', () => {
    const d = [dong(0, 0), dong(1, 10), dong(2, 20), dong(3, 40)]
    const r = chiaDoan(d)
    expect(r[0]?.map((x) => x.i)).toEqual([0, 1, 2])
    expect(r[1]?.map((x) => x.i)).toEqual([3])
  })

  it('giới hạn đoạn đầu tính từ dòng đầu tiên của bảng, và dòng đúng +30 s đã thuộc đoạn sau', () => {
    const d = [dong(100, 100), dong(101, 105), dong(102, 110), dong(103, 115), dong(104, 120), dong(105, 130)]
    const r = chiaDoan(d)
    expect(r[0]?.map((x) => x.i)).toEqual([100, 101, 102, 103, 104])
    expect(r[1]?.map((x) => x.i)).toEqual([105])
  })

  it('đoạn đầu kéo dài tới tối thiểu 3 dòng', () => {
    const d = [dong(0, 0), dong(1, 40), dong(2, 80), dong(3, 120)]
    const r = chiaDoan(d)
    expect(r[0]?.map((x) => x.i)).toEqual([0, 1, 2])
    expect(r[1]?.map((x) => x.i)).toEqual([3])
  })

  it('10 phút mỗi 5 s cho đoạn 6, 36, 36, ...', () => {
    const d = Array.from({ length: 120 }, (_, i) => dong(i, i * 5))
    const r = chiaDoan(d)
    expect(r.map((c) => c.length)).toEqual([6, 36, 36, 36, 6])
  })

  it('ghép lại bằng đúng bảng vào, không đoạn rỗng', () => {
    const d = Array.from({ length: 77 }, (_, i) => dong(i, i * 7))
    const r = chiaDoan(d)
    expect(r.flat()).toEqual(d)
    expect(r.every((c) => c.length > 0)).toBe(true)
  })

  it('dòng trống cả hai ô vẫn nằm trong đoạn của nó', () => {
    const d = [dong(0, 0), dong(1, 5, '', ' '), dong(2, 10)]
    expect(chiaDoan(d)).toEqual([d])
  })
})

describe('batDauMsSau', () => {
  const d = [dong(0, 0), dong(1, 5, ' ', ''), dong(2, 10, '', '  '), dong(3, 15, 'x', ''), dong(4, 20, '', 'y')]

  it('trả batDauMs của dòng tại vị trí khi nó có chữ', () => {
    expect(batDauMsSau(d, 0)).toBe(0)
  })

  it('bỏ qua dòng trống cả hai ô', () => {
    expect(batDauMsSau(d, 1)).toBe(15_000)
  })

  it('dòng chỉ có bản gốc hoặc chỉ có bản dịch vẫn tính', () => {
    expect(batDauMsSau(d, 4)).toBe(20_000)
  })

  it('hết bảng thì undefined', () => {
    expect(batDauMsSau(d, 5)).toBeUndefined()
    expect(batDauMsSau([dong(0, 0, '', '')], 0)).toBeUndefined()
  })
})
