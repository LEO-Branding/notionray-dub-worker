import { describe, expect, it } from 'vitest'
import { dinhDangTien, uocLongTieng, uocPhuDe } from './tinhTien.js'

describe('uocPhuDe', () => {
  it('gpt-4.1-mini: (soKyTu/4) tokens × ($0.40 vào + $1.60 ra)/1M', () => {
    // 20_000 ký tự → 5_000 tokens × $2.00/1M = $0.01
    expect(uocPhuDe(20_000, 'gpt-4.1-mini')).toBeCloseTo(0.01, 6)
  })

  it('giá theo model đang dùng: deepseek-flash giờ cao điểm $0.30 + $1.20, claude-opus-5-5 $4 + $20', () => {
    expect(uocPhuDe(20_000, 'deepseek-flash')).toBeCloseTo(0.0075, 6)
    expect(uocPhuDe(20_000, 'claude-opus-5-5')).toBeCloseTo(0.12, 6)
  })

  it('model không có trong bảng giá → null, không đoán', () => {
    expect(uocPhuDe(20_000, 'gpt-9')).toBeNull()
  })
})

describe('uocLongTieng', () => {
  it('giọng OpenAI: soKyTu × $15/1M', () => {
    // 800 ký tự × $15/1M = $0.012
    expect(uocLongTieng(800, 'alloy')).toBeCloseTo(0.012, 6)
  })

  it('giọng local: $0', () => {
    expect(uocLongTieng(800, 'local:minh-ab12')).toBe(0)
  })
})

describe('dinhDangTien', () => {
  it('định dạng $ + 3 chữ số thập phân', () => {
    expect(dinhDangTien(0.012)).toBe('$0.012')
    expect(dinhDangTien(1.5)).toBe('$1.500')
  })

  it('null → "?"', () => {
    expect(dinhDangTien(null)).toBe('?')
  })
})
