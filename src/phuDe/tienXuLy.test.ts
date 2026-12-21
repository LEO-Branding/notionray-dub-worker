import { describe, expect, it } from 'vitest'
import { gopCau, kepChong, locNhieu, tachCau, toiDaAmTiet } from './tienXuLy.js'
import type { DoanTho } from './ytdlp.js'

// Ported from VietDub captionPreprocessor.test.ts, seconds → ms.
describe('locNhieu', () => {
  it('removes segments that are only noise tags', () => {
    const d: DoanTho[] = [
      { text: '[Music]', startMs: 0, durMs: 3000 },
      { text: 'Hello world.', startMs: 3000, durMs: 2000 },
      { text: '[Applause]', startMs: 5000, durMs: 2000 },
    ]
    const r = locNhieu(d)
    expect(r).toHaveLength(1)
    expect(r[0]?.text).toBe('Hello world.')
  })

  it('strips noise tags from mixed text', () => {
    const d: DoanTho[] = [{ text: '[Music] Hello everyone', startMs: 0, durMs: 2000 }]
    const r = locNhieu(d)
    expect(r).toHaveLength(1)
    expect(r[0]?.text).toBe('Hello everyone')
  })

  it('removes segment if text is empty after stripping', () => {
    const d: DoanTho[] = [{ text: '[Music] [Laughter]', startMs: 0, durMs: 2000 }]
    expect(locNhieu(d)).toHaveLength(0)
  })

  it('handles case-insensitive tags', () => {
    const d: DoanTho[] = [
      { text: '[MUSIC]', startMs: 0, durMs: 2000 },
      { text: '[music]', startMs: 2000, durMs: 2000 },
    ]
    expect(locNhieu(d)).toHaveLength(0)
  })

  it('preserves segments without noise tags', () => {
    const d: DoanTho[] = [
      { text: 'This is fine.', startMs: 0, durMs: 2000 },
      { text: 'So is this.', startMs: 2000, durMs: 2000 },
    ]
    expect(locNhieu(d)).toHaveLength(2)
  })

  it('handles empty array', () => {
    expect(locNhieu([])).toEqual([])
  })

  it('strips speaker marker >> from start of text', () => {
    const d: DoanTho[] = [
      { text: '>> Well, this is nice.', startMs: 0, durMs: 2000 },
      { text: '>> Hello there.', startMs: 2000, durMs: 2000 },
    ]
    const r = locNhieu(d)
    expect(r).toHaveLength(2)
    expect(r[0]?.text).toBe('Well, this is nice.')
    expect(r[1]?.text).toBe('Hello there.')
  })

  it('strips >> combined with noise tags', () => {
    const d: DoanTho[] = [{ text: '>> [panting]', startMs: 0, durMs: 2000 }]
    expect(locNhieu(d)).toHaveLength(0)
  })
})

// Auto-captions (seen on u1dW4z5Ye90) put sentence ends mid-cue; without this step gopCau built
// 2–4-sentence blocks that the translator split back apart and the row count no longer matched.
describe('tachCau', () => {
  it('tách cue tại ". Xxx" bên trong, chia durMs theo tỉ lệ ký tự, tổng durMs không đổi, startMs liên tục', () => {
    const d: DoanTho[] = [{ text: 'clicking the join button. Also, give it a like', startMs: 1000, durMs: 3000 }]
    const r = tachCau(d)
    expect(r.map((x) => x.text)).toEqual(['clicking the join button.', 'Also, give it a like'])
    expect(r[0]).toMatchObject({ startMs: 1000 })
    expect(r[1]?.startMs).toBe(1000 + (r[0]?.durMs ?? 0))
    expect((r[0]?.durMs ?? 0) + (r[1]?.durMs ?? 0)).toBe(3000)
    // 25 vs 20 chars → roughly 5:4
    expect(r[0]?.durMs).toBeGreaterThan(r[1]?.durMs ?? 0)
  })

  it('nhiều ranh giới trong một cue, kể cả ? ! … và dấu ngoặc/nháy sau dấu câu', () => {
    const d: DoanTho[] = [{ text: 'Really? Yes! "Sure." Then go… Now.', startMs: 0, durMs: 5000 }]
    expect(tachCau(d).map((x) => x.text)).toEqual(['Really?', 'Yes!', '"Sure."', 'Then go…', 'Now.'])
  })

  it('không tách khi sau dấu câu là chữ thường (e.g. this), số thập phân (3.5 mm) hay không có khoảng trắng', () => {
    const d: DoanTho[] = [
      { text: 'use e.g. this one', startMs: 0, durMs: 1000 },
      { text: 'about 3.5 mm wide', startMs: 1000, durMs: 1000 },
      { text: 'end.Next', startMs: 2000, durMs: 1000 },
      { text: 'plain cue without punctuation', startMs: 3000, durMs: 1000 },
    ]
    expect(tachCau(d)).toEqual(d)
  })

  // u1dW4z5Ye90's last cue: a 30-char sentence got < 50 ms, rounded to the same `06:55.4` as the
  // next row's start. Every piece is at least one table tick, even if that overruns the cue.
  it('cue rất ngắn: mỗi phần ≥ 100 ms (độ phân giải bảng), start các phần cộng dồn nên không trùng sau làm tròn', () => {
    const d: DoanTho[] = [{ text: "I'll see you in the next one. Until then, bye.", startMs: 415400, durMs: 60 }]
    const r = tachCau(d)
    expect(r).toHaveLength(2)
    expect(r[0]).toEqual({ text: "I'll see you in the next one.", startMs: 415400, durMs: 100 })
    expect(r[1]).toEqual({ text: 'Until then, bye.', startMs: 415500, durMs: 100 })
  })

  it('sau tachCau, gopCau không còn gộp qua ranh giới câu nằm giữa cue', () => {
    const d: DoanTho[] = [
      { text: 'consider donating. Also, give', startMs: 0, durMs: 2000 },
      { text: 'it a like.', startMs: 2000, durMs: 1000 },
    ]
    expect(gopCau(tachCau(d)).map((x) => x.text)).toEqual(['consider donating.', 'Also, give it a like.'])
  })
})

// Seen on u1dW4z5Ye90 after tachCau: 16/89 rows started before the previous row ended.
describe('kepChong', () => {
  it('hàng kết thúc sau khi hàng kế bắt đầu → kéo end về start hàng kế; hàng không chồng giữ nguyên', () => {
    const d: DoanTho[] = [
      { text: 'a', startMs: 9500, durMs: 2700 }, // ends 12200, next starts 10400
      { text: 'b', startMs: 10400, durMs: 7600 }, // ends 18000, next starts 18000 (touching, fine)
      { text: 'c', startMs: 18000, durMs: 1000 },
    ]
    expect(kepChong(d)).toEqual([
      { text: 'a', startMs: 9500, durMs: 900 },
      { text: 'b', startMs: 10400, durMs: 7600 },
      { text: 'c', startMs: 18000, durMs: 1000 },
    ])
  })

  it('hàng kế bắt đầu không muộn hơn hàng này (cùng start) → không kéo (tránh hàng 0 ms)', () => {
    const d: DoanTho[] = [
      { text: 'a', startMs: 1000, durMs: 500 },
      { text: 'b', startMs: 1000, durMs: 800 },
    ]
    expect(kepChong(d)).toEqual(d)
  })

  it('mảng rỗng / một phần tử → nguyên vẹn', () => {
    expect(kepChong([])).toEqual([])
    const d: DoanTho[] = [{ text: 'a', startMs: 0, durMs: 10 }]
    expect(kepChong(d)).toEqual(d)
  })
})

// The two real last cues of u1dW4z5Ye90: overlapping, sentence boundary mid-cue. Without the
// raw clamp the pieces came out of time order and the merged sentence had a negative duration,
// showing as `06:55.4–06:55.5` followed by a row that also started at `06:55.4`.
describe('kepChong → tachCau → gopCau trên cue auto-caption chồng nhau', () => {
  it('trục thời gian đơn điệu, không hàng nào âm hay trùng start', () => {
    const raw: DoanTho[] = [
      { text: "subscribe to my channel. I'll see you in", startMs: 411680, durMs: 6120 },
      { text: 'the next one. Until then, bye.', startMs: 413440, durMs: 4360 },
    ]
    const r = kepChong(gopCau(tachCau(kepChong(raw))))
    expect(r.map((x) => x.text)).toEqual(['subscribe to my channel.', "I'll see you in the next one.", 'Until then, bye.'])
    for (let k = 0; k < r.length; k++) {
      const x = r[k] as DoanTho
      expect(x.durMs).toBeGreaterThan(0)
      if (k > 0) expect(x.startMs).toBeGreaterThanOrEqual((r[k - 1] as DoanTho).startMs + (r[k - 1] as DoanTho).durMs)
    }
    expect(r[2]).toEqual({ text: 'Until then, bye.', startMs: 415394, durMs: 2406 })
  })

  it('gopDoan lấy end lớn nhất trong nhóm nên không bao giờ ra thời lượng âm', () => {
    const d: DoanTho[] = [
      { text: 'later in text', startMs: 5000, durMs: 1000 },
      { text: 'earlier in time.', startMs: 4000, durMs: 500 },
    ]
    expect(gopCau(d)).toEqual([{ text: 'later in text earlier in time.', startMs: 5000, durMs: 1000 }])
  })
})

// Ported from VietDub sentenceMerger.test.ts, seconds → ms; `children` dropped (DoanTho has no such field).
describe('gopCau', () => {
  it('merges segments not ending with sentence punctuation', () => {
    const d: DoanTho[] = [
      { text: 'This is a very', startMs: 0, durMs: 1500 },
      { text: 'important concept', startMs: 1500, durMs: 1500 },
      { text: 'that changes everything.', startMs: 3000, durMs: 2000 },
    ]
    const r = gopCau(d)
    expect(r).toEqual([{ text: 'This is a very important concept that changes everything.', startMs: 0, durMs: 5000 }])
  })

  it('does not merge across large gaps (>500ms)', () => {
    const d: DoanTho[] = [
      { text: 'First sentence', startMs: 0, durMs: 2000 },
      { text: 'Second sentence.', startMs: 3000, durMs: 2000 },
    ]
    expect(gopCau(d)).toHaveLength(2)
  })

  it('does not merge when segment ends with sentence punctuation', () => {
    const d: DoanTho[] = [
      { text: 'Hello world.', startMs: 0, durMs: 1500 },
      { text: 'How are you?', startMs: 1600, durMs: 1500 },
    ]
    expect(gopCau(d)).toHaveLength(2)
  })

  it('caps merged segment duration at 10 000 ms', () => {
    const d: DoanTho[] = []
    for (let i = 0; i < 20; i++) d.push({ text: `word${i}`, startMs: i * 1000, durMs: 900 })
    const r = gopCau(d)
    for (const m of r) expect(m.durMs).toBeLessThanOrEqual(10_000)
    expect(r.length).toBeGreaterThan(1)
  })

  it('handles a single segment', () => {
    const d: DoanTho[] = [{ text: 'Solo segment.', startMs: 0, durMs: 2000 }]
    expect(gopCau(d)).toEqual([{ text: 'Solo segment.', startMs: 0, durMs: 2000 }])
  })

  it('handles empty array', () => {
    expect(gopCau([])).toEqual([])
  })

  it('treats ellipsis as a sentence ending', () => {
    const d: DoanTho[] = [
      { text: 'Well...', startMs: 0, durMs: 1000 },
      { text: 'not exactly', startMs: 1000, durMs: 1000 },
      { text: 'what I meant.', startMs: 2000, durMs: 1500 },
    ]
    const r = gopCau(d)
    expect(r).toHaveLength(2)
    expect(r[0]?.text).toBe('Well...')
  })

  it('merges across small gaps (<500ms)', () => {
    const d: DoanTho[] = [
      { text: 'This is', startMs: 0, durMs: 1000 },
      { text: 'a test.', startMs: 1300, durMs: 1000 },
    ]
    const r = gopCau(d)
    expect(r).toHaveLength(1)
    expect(r[0]?.text).toBe('This is a test.')
  })

  // Brief's boundary is strict (merge only when gap < 500 ms) — differs from VietDub's
  // ported `sentenceMerger.ts`, which still merges when the gap is exactly 500 ms.
  it('does not merge when the gap is exactly 500 ms', () => {
    const d: DoanTho[] = [
      { text: 'First', startMs: 0, durMs: 1000 },
      { text: 'Second.', startMs: 1500, durMs: 1000 },
    ]
    expect(gopCau(d)).toHaveLength(2)
  })
})

describe('toiDaAmTiet', () => {
  it('max(4, floor(khungMs / 1000 × 4.5)); khung = tới đầu dòng sau, dòng cuối = thời lượng của chính nó', () => {
    expect(
      toiDaAmTiet([
        { text: 'a', startMs: 0, durMs: 500 },
        { text: 'b', startMs: 2000, durMs: 300 },
        { text: 'c', startMs: 2500, durMs: 400 },
        { text: 'd', startMs: 2900, durMs: 3000 },
      ]),
    ).toEqual([9, 4, 4, 13])
  })

  it('mảng rỗng → []', () => {
    expect(toiDaAmTiet([])).toEqual([])
  })
})
