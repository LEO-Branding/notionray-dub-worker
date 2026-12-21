import { describe, expect, it } from 'vitest'
import { parseTuJson3, type Tu } from '../phuDe/ytdlp.js'
import { datMenhDe, tachMenhDe } from './menhDe.js'

function tu(text: string, startMs: number, endMs: number): Tu {
  return { text, startMs, endMs }
}

// Row [0, 2500): "hello there" ends at 300, then a pause up to `sauMs`.
function haiTu(sauMs: number): Tu[] {
  return [tu('hello there', 0, 300), tu('my friends', sauMs, sauMs + 500)]
}

const DONG = { batDauMs: 0, ketThucMs: 2500, viet: 'Xin chào, các bạn.' }

describe('tachMenhDe', () => {
  // The shape YouTube auto-captions actually have: one event, contiguous word segs (each word
  // "ends" where the next starts), a long word followed by a real pause, and a long word with
  // no pause after it. Only the pause may become an anchor.
  it('sự kiện auto-caption thật: chỉ một neo ở khoảng lặng sau từ dài, từ dài không lặng không thành neo', () => {
    const tuNgu = parseTuJson3([
      {
        tStartMs: 0,
        dDurationMs: 5000,
        segs: [
          { utf8: 'So' }, { utf8: ' today', tOffsetMs: 300 }, { utf8: ' we\'re', tOffsetMs: 600 },
          { utf8: ' talking', tOffsetMs: 900 }, { utf8: ' about', tOffsetMs: 1300 },
          { utf8: ' unbelievably', tOffsetMs: 1600 }, { utf8: ' good', tOffsetMs: 3200 },
          { utf8: ' coffee', tOffsetMs: 3500 }, { utf8: ' extraordinarily', tOffsetMs: 3900 }, { utf8: ' cheap', tOffsetMs: 4700 },
        ],
      },
    ])
    const ra = tachMenhDe({ batDauMs: 0, ketThucMs: 5000, viet: 'Hôm nay ta bàn về thứ khó tin, cà phê ngon mà rẻ.' }, tuNgu)
    expect(ra).toEqual([
      { text: 'Hôm nay ta bàn về thứ khó tin,', lechMs: 0 },
      { text: 'cà phê ngon mà rẻ.', lechMs: 3200 },
    ])
  })

  it('khoảng lặng đúng 700 ms → neo; 699 ms → không', () => {
    expect(tachMenhDe(DONG, haiTu(1000))).toEqual([
      { text: 'Xin chào,', lechMs: 0 },
      { text: 'các bạn.', lechMs: 1000 },
    ])
    expect(tachMenhDe(DONG, haiTu(999))).toEqual([{ text: 'Xin chào, các bạn.', lechMs: 0 }])
  })

  it('mệnh đề dưới 1000 ms → bỏ neo (cả đầu lẫn cuối dòng)', () => {
    const dau = [tu('hello there', 100, 399), tu('my friends', 1099, 1500)]
    expect(tachMenhDe({ ...DONG, batDauMs: 100 }, dau)).toHaveLength(1)
    expect(tachMenhDe({ ...DONG, ketThucMs: 1999 }, haiTu(1000))).toHaveLength(1)
  })

  it('mệnh đề chỉ có 1 từ → bỏ neo', () => {
    expect(tachMenhDe(DONG, [tu('hello', 0, 300), tu('my friends', 1000, 1500)])).toHaveLength(1)
  })

  it('ba neo hợp lệ → chỉ giữ 2 neo có khoảng lặng lớn nhất (tối đa 3 mệnh đề)', () => {
    const tuNgu = [tu('a b', 0, 200), tu('c d', 1000, 1200), tu('e f', 2500, 2700), tu('g h', 4500, 4700)]
    const ra = tachMenhDe({ batDauMs: 0, ketThucMs: 8000, viet: 'aaaa, bbbbbbbb, ccccccccccc, dddddddddddddddddd.' }, tuNgu)
    expect(ra).toEqual([
      { text: 'aaaa, bbbbbbbb,', lechMs: 0 },
      { text: 'ccccccccccc,', lechMs: 2500 },
      { text: 'dddddddddddddddddd.', lechMs: 4500 },
    ])
  })

  it('chọn chỗ cắt ở dấu câu gần vị trí tỉ lệ của neo nhất', () => {
    // Anchor at 60% of the row → char 29.4 of 49: the cut at 34 beats the one at 21.
    const ra = tachMenhDe({ batDauMs: 0, ketThucMs: 4000, viet: 'aaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbb, ccccccccccccc.' }, [tu('a b', 0, 200), tu('c d', 2400, 2600)])
    expect(ra).toEqual([
      { text: 'aaaaaaaaaaaaaaaaaaaa, bbbbbbbbbbb,', lechMs: 0 },
      { text: 'ccccccccccccc.', lechMs: 2400 },
    ])
  })

  it('hai neo cùng gần một dấu phẩy → neo đầu lấy chỗ cắt, neo sau bị bỏ; không mệnh đề rỗng hay lặp', () => {
    // Anchors at 33% and 67%; the only cut is at 22 of 46 (48%), within ±25% of both.
    const viet = `${'a'.repeat(21)}, ${'b'.repeat(21)}.`
    const ra = tachMenhDe({ batDauMs: 0, ketThucMs: 6000, viet }, [tu('a b', 0, 200), tu('c d', 2000, 2200), tu('e f', 4000, 4200)])
    expect(ra).toEqual([
      { text: `${'a'.repeat(21)},`, lechMs: 0 },
      { text: `${'b'.repeat(21)}.`, lechMs: 2000 },
    ])
  })

  it('dấu câu gần nhất nằm ngoài ±25% độ dài dòng → bỏ neo, đọc cả dòng', () => {
    // Anchor at 50% → char 21.5 of 43; the only cut is at 39 (17.5 away > 10.75).
    const viet = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, bb.'
    expect(tachMenhDe({ batDauMs: 0, ketThucMs: 4000, viet }, [tu('a b', 0, 200), tu('c d', 2000, 2600)])).toEqual([{ text: viet, lechMs: 0 }])
  })

  it('chỉ có dấu câu cuối, số thập phân "3,5", không có từ, hay viet trống → cả dòng', () => {
    expect(tachMenhDe({ ...DONG, viet: 'Xin chào các bạn.' }, haiTu(1000))).toEqual([{ text: 'Xin chào các bạn.', lechMs: 0 }])
    expect(tachMenhDe({ ...DONG, viet: 'Giá 3,5 triệu đồng' }, haiTu(1000))).toHaveLength(1)
    expect(tachMenhDe(DONG, [])).toEqual([{ text: 'Xin chào, các bạn.', lechMs: 0 }])
    expect(tachMenhDe({ ...DONG, viet: '  ' }, haiTu(1000))).toEqual([{ text: '', lechMs: 0 }])
  })

  it('chỉ xét từ nằm trong [batDauMs, ketThucMs) của dòng', () => {
    // The pause sits before a word that belongs to the NEXT row.
    expect(tachMenhDe(DONG, [tu('hello there', 0, 300), tu('my friends', 2500, 3000)])).toHaveLength(1)
  })
})

describe('datMenhDe', () => {
  it('không chồng nhau → mỗi mệnh đề ở đúng neo của nó', () => {
    expect(datMenhDe([0, 1000], [500, 500])).toEqual([0, 1000])
  })

  it('mệnh đề trước tràn qua neo → mệnh đề sau bắt đầu 50 ms sau nó', () => {
    expect(datMenhDe([0, 1000, 2500], [800, 1700, 300])).toEqual([0, 1000, 2750])
  })
})
