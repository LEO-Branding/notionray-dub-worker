import { describe, expect, it } from 'vitest'
import { khopThoiLuong, type DauRa, type DauVao } from './khopThoiLuong.js'

// One row alone in slot [0, budget + 50): budget after the 50 ms GAP is exactly `budget`.
function mot(amMs: number, budget = 1000) {
  return khopThoiLuong([{ i: 0, batDauMs: 0, ketThucMs: budget + 50, amMs }])[0]
}

describe('khopThoiLuong', () => {
  it('vừa khít trong budget → heSo 1, video 1, playDur = amMs', () => {
    const ra = khopThoiLuong([{ i: 0, batDauMs: 0, ketThucMs: 2500, amMs: 2000 }])
    expect(ra).toEqual([{ i: 0, heSo: 1, tocDoVideo: 1, playStart: 0, playDur: 2000 }])
  })

  // A Vietnamese line much shorter than its source slot left ~2 s of silence (owner, 2026-10-23):
  // the audio is slowed to at most 0.9x, only when it would otherwise leave ≥ 1 s unfilled.
  describe('câu ngắn hơn slot → đọc chậm lại, tối thiểu 0.9', () => {
    it('hở ≥ 1 s, r ≥ 0.9 → heSo = ceil3(r), lấp vừa budget', () => {
      expect(mot(19000, 20000)).toEqual({ i: 0, heSo: 0.95, tocDoVideo: 1, playStart: 0, playDur: 20000 })
    })

    it('hở nhiều, r < 0.9 → heSo kẹp ở 0.9, vẫn còn hở', () => {
      // câu 26 của IFNum8_oAD8: 4665 ms trong slot 7000 ms
      expect(mot(4665, 6950)).toEqual({ i: 0, heSo: 0.9, tocDoVideo: 1, playStart: 0, playDur: 5184 })
    })

    it('hở dưới 1 s → giữ nguyên tốc độ', () => {
      expect(mot(4001, 5000)).toEqual({ i: 0, heSo: 1, tocDoVideo: 1, playStart: 0, playDur: 4001 })
    })

    it('hở đúng 1 s → đọc chậm', () => {
      expect(mot(4000, 5000)).toEqual({ i: 0, heSo: 0.9, tocDoVideo: 1, playStart: 0, playDur: 4445 })
    })

    it('clip rỗng → giữ nguyên, playDur 0', () => {
      expect(mot(0, 5000)).toEqual({ i: 0, heSo: 1, tocDoVideo: 1, playStart: 0, playDur: 0 })
    })
  })

  describe('bảng §3.4 theo r = amMs / budget', () => {
    it('r = 1 đúng biên → không tăng tốc, không làm chậm video', () => {
      expect(mot(1000)).toEqual({ i: 0, heSo: 1, tocDoVideo: 1, playStart: 0, playDur: 1000 })
    })

    it('1 < r ≤ 1.1 (vùng chết) → chỉ tăng tốc tiếng, heSo = r', () => {
      expect(mot(1050)).toEqual({ i: 0, heSo: 1.05, tocDoVideo: 1, playStart: 0, playDur: 1000 })
    })

    it('r = 1.1 đúng biên → vẫn ở vùng chết, playDur không vượt budget dù 1.1 không biểu diễn chính xác', () => {
      expect(mot(1100)).toEqual({ i: 0, heSo: 1.1, tocDoVideo: 1, playStart: 0, playDur: 1000 })
    })

    it('r vừa quá 1.1 → video floor05(2/(1+r)), heSo ceil3(r·v)', () => {
      // v = floor05(2 / 2.101 = 0.9519) = 0.95; heSo = ceil3(1.101 × 0.95 = 1.04595) = 1.046
      expect(mot(1101)).toEqual({ i: 0, heSo: 1.046, tocDoVideo: 0.95, playStart: 0, playDur: 1000 })
    })

    // Just past r = 1.1053, 2/(1+r) dips under 0.95 and floors to 0.90, so r·v ≈ 0.995: the video
    // slow-down alone covers the overflow, and heSo must not fall below 1 (the app drops it).
    it('r = 1.106 → v rơi xuống 0.90, r·v < 1 → heSo kẹp ở 1, chỉ làm chậm video', () => {
      expect(mot(1106)).toEqual({ i: 0, heSo: 1, tocDoVideo: 0.9, playStart: 0, playDur: 996 })
    })

    it('r = 1.2 → ngoài vùng chết: video floor05(2/2.2 = 0.909) = 0.9, heSo ceil3(1.08)', () => {
      expect(mot(1200)).toEqual({ i: 0, heSo: 1.08, tocDoVideo: 0.9, playStart: 0, playDur: 1000 })
    })

    // YouTube floors the playback rate to 0.05 steps (wave B probe: 0.88 plays as 0.85), so v must
    // already be on that grid or playDur would not match what plays.
    it('r = 1.3 → 2/2.3 = 0.8696 floor về bậc 0.05 = 0.85 (không phải 0.86), heSo ceil3(1.105)', () => {
      expect(mot(1300)).toEqual({ i: 0, heSo: 1.105, tocDoVideo: 0.85, playStart: 0, playDur: 1000 })
    })

    it('r = 1.5 → gặp nhau giữa đường: video 0.8, tiếng 1.2', () => {
      expect(mot(1500)).toEqual({ i: 0, heSo: 1.2, tocDoVideo: 0.8, playStart: 0, playDur: 1000 })
    })

    it('r = 5/3 đúng biên → hai hàng giữa gặp nhau: video 0.75, heSo 1.25', () => {
      expect(mot(5000, 3000)).toEqual({ i: 0, heSo: 1.25, tocDoVideo: 0.75, playStart: 0, playDur: 3000 })
    })

    it('5/3 < r ≤ 2 → video chặn ở 0.75, heSo ceil3(0.75·r)', () => {
      expect(mot(1800)).toEqual({ i: 0, heSo: 1.35, tocDoVideo: 0.75, playStart: 0, playDur: 1000 })
    })

    it('r = 2 đúng biên → heSo 1.5, vừa khít budget, không đẩy', () => {
      expect(mot(2000)).toEqual({ i: 0, heSo: 1.5, tocDoVideo: 0.75, playStart: 0, playDur: 1000 })
    })

    it('r > 2 → heSo 1.5, video 0.75, đoạn sau bị đẩy như cũ', () => {
      const ra = khopThoiLuong([
        { i: 0, batDauMs: 0, ketThucMs: 1050, amMs: 2100 },
        { i: 1, batDauMs: 1050, ketThucMs: 1700, amMs: 500 },
      ])
      expect(ra).toEqual([
        { i: 0, heSo: 1.5, tocDoVideo: 0.75, playStart: 0, playDur: 1050 },
        { i: 1, heSo: 1, tocDoVideo: 1, playStart: 1100, playDur: 500 },
      ])
    })
  })

  it('mọi r ≤ 2: playDur ≤ budget sau làm tròn, heSo ∈ [0.9, 1.5], video ∈ [0.75, 1] trên bậc 0.05', () => {
    for (const budget of [137, 950, 1000, 2333, 7919]) {
      for (let amMs = 0; amMs <= 2 * budget; amMs += budget >= 1000 ? 1 : 7) {
        const r = mot(amMs, budget)!
        expect(r.playDur).toBeLessThanOrEqual(budget)
        expect(r.heSo).toBeGreaterThanOrEqual(0.9)
        // Slowed only with ≥ 1 s left to fill, and never on a slowed video.
        if (r.heSo < 1) expect(budget - amMs).toBeGreaterThanOrEqual(1000)
        if (r.heSo < 1) expect(r.tocDoVideo).toBe(1)
        expect(r.heSo).toBeLessThanOrEqual(1.5)
        expect(r.tocDoVideo).toBeGreaterThanOrEqual(0.75)
        expect(r.tocDoVideo).toBeLessThanOrEqual(1)
        expect(Math.round(r.tocDoVideo * 20) / 20).toBe(r.tocDoVideo)
        expect(Math.round(r.heSo * 1000) / 1000).toBe(r.heSo)
      }
    }
  })

  it('lệch nặng → đoạn sau bị đẩy trễ hơn batDauMs gốc của nó', () => {
    const ra = khopThoiLuong([
      { i: 0, batDauMs: 0, ketThucMs: 1000, amMs: 5000 },
      { i: 1, batDauMs: 100, ketThucMs: 3500, amMs: 500 },
    ])
    expect(ra).toEqual([
      { i: 0, heSo: 1.5, tocDoVideo: 0.75, playStart: 0, playDur: 2500 },
      { i: 1, heSo: 1, tocDoVideo: 1, playStart: 2550, playDur: 500 },
    ])
  })

  it('khoảng cách tối thiểu 50 ms lan liên tiếp qua nhiều đoạn (chuỗi 3 đoạn)', () => {
    // Proves the gap propagates through a chain of pushes, not just a single pair.
    const ra = khopThoiLuong([
      { i: 0, batDauMs: 0, ketThucMs: 1000, amMs: 1000 },
      { i: 1, batDauMs: 60, ketThucMs: 1500, amMs: 800 },
      { i: 2, batDauMs: 750, ketThucMs: 2000, amMs: 200 },
    ])
    expect(ra).toEqual([
      { i: 0, heSo: 1.5, tocDoVideo: 0.75, playStart: 0, playDur: 500 },
      { i: 1, heSo: 1.5, tocDoVideo: 0.75, playStart: 550, playDur: 400 },
      { i: 2, heSo: 1, tocDoVideo: 1, playStart: 1000, playDur: 200 },
    ])
  })

  it('mảng rỗng → []', () => {
    expect(khopThoiLuong([])).toEqual([])
  })

  it('playStart bị đẩy làm co budget đoạn CUỐI (tính từ playStart, không phải batDauMs)', () => {
    // From batDauMs the last row would fit (budget 1350); from its pushed playStart (budget 400)
    // r = 1.125: v = floor05(0.941) = 0.90, heSo = ceil3(1.0125) = 1.013.
    const ra = khopThoiLuong([
      { i: 0, batDauMs: 0, ketThucMs: 1000, amMs: 2000 },
      { i: 1, batDauMs: 100, ketThucMs: 1500, amMs: 450 },
    ])
    expect(ra).toEqual([
      { i: 0, heSo: 1.5, tocDoVideo: 0.75, playStart: 0, playDur: 1000 },
      { i: 1, heSo: 1.013, tocDoVideo: 0.9, playStart: 1050, playDur: 400 },
    ])
  })

  it('budget ≤ 0 → heSo 1.5 và video 0.75 ngay cả khi amMs nhỏ', () => {
    const ra = khopThoiLuong([
      { i: 0, batDauMs: 0, ketThucMs: 1000, amMs: 300 },
      { i: 1, batDauMs: 40, ketThucMs: 1000, amMs: 100 },
    ])
    expect(ra).toEqual([
      { i: 0, heSo: 1.5, tocDoVideo: 0.75, playStart: 0, playDur: 150 },
      { i: 1, heSo: 1, tocDoVideo: 1, playStart: 200, playDur: 100 },
    ])
  })

  it('làm tròn về phía giữ clip trong budget: v floor05, heSo ceil3, playDur dùng giá trị ĐÃ làm tròn', () => {
    // r = 1150/1000: raw v = 0.9302 → 0.90; raw heSo = 1.035 → 1.035; 1150 × 0.9 / 1.035 = 1000 → 1000.
    expect(mot(1150)).toEqual({ i: 0, heSo: 1.035, tocDoVideo: 0.9, playStart: 0, playDur: 1000 })
    // r = 1000/900 = 1.111: v = 0.90 and r·v = 1.0000000000000002 in binary — ceil3 must give 1, not 1.001.
    expect(mot(1000, 900)).toEqual({ i: 0, heSo: 1, tocDoVideo: 0.9, playStart: 0, playDur: 900 })
  })

  it('amMs = 0 → heSo 1, playDur 0', () => {
    const ra = khopThoiLuong([{ i: 0, batDauMs: 0, ketThucMs: 1000, amMs: 0 }])
    expect(ra).toEqual([{ i: 0, heSo: 1, tocDoVideo: 1, playStart: 0, playDur: 0 }])
  })
})

describe('khopThoiLuong tiếp nối từ chunk trước', () => {
  // Deterministic PRNG so a failing seed reproduces.
  function mulberry32(seed: number) {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  function bang(rand: () => number): DauVao[] {
    const n = 5 + Math.floor(rand() * 56)
    const ra: DauVao[] = []
    let t = Math.floor(rand() * 2000)
    for (let i = 0; i < n; i++) {
      const slot = 200 + Math.floor(rand() * 4000)
      // Up to 3× the slot forces pushes and the no-budget branch.
      const amMs = Math.floor(rand() * slot * (rand() < 0.4 ? 3 : 1))
      ra.push({ i, batDauMs: t, ketThucMs: t + slot, amMs })
      t += slot + Math.floor(rand() * 300)
    }
    return ra
  }

  function theoChunk(all: readonly DauVao[], cat: number[]): DauRa[] {
    const ra: DauRa[] = []
    const bien = [0, ...cat, all.length]
    let truoc: { playStart: number; playDur: number } | undefined
    for (let c = 0; c + 1 < bien.length; c++) {
      const chunk = all.slice(bien[c], bien[c + 1])
      const sau = all[bien[c + 1] as number]
      const kq = khopThoiLuong(chunk, { truoc, batDauMsSau: sau?.batDauMs })
      ra.push(...kq)
      const cuoi = kq[kq.length - 1] as DauRa
      truoc = { playStart: cuoi.playStart, playDur: cuoi.playDur }
    }
    return ra
  }

  it('200 bảng ngẫu nhiên: fit từng chunk = fit một lượt', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rand = mulberry32(seed)
      const all = bang(rand)
      const cat = new Set<number>()
      const soCat = 1 + Math.floor(rand() * 4)
      for (let k = 0; k < soCat; k++) cat.add(1 + Math.floor(rand() * (all.length - 1)))
      const dsCat = [...cat].sort((a, b) => a - b)
      expect(theoChunk(all, dsCat), `seed ${seed}, cắt tại ${dsCat.join(',')}`).toEqual(khopThoiLuong(all))
    }
  })

  const hang = (i: number, batDauMs: number, ketThucMs: number, amMs: number): DauVao => ({ i, batDauMs, ketThucMs, amMs })

  it('đẩy vượt biên chunk: hàng đầu chunk sau bị đẩy bởi playStart+playDur của chunk trước', () => {
    const all = [hang(0, 0, 1000, 3000), hang(1, 1000, 2000, 500)]
    const mot = khopThoiLuong(all)
    expect((mot[1] as DauRa).playStart).toBeGreaterThan(1000)
    const a = khopThoiLuong([all[0] as DauVao], { batDauMsSau: 1000 })
    const b = khopThoiLuong([all[1] as DauVao], { truoc: a[0] as DauRa })
    expect([...a, ...b]).toEqual(mot)
  })

  it('budget <= 0 ở đầu chunk: catch-up tối đa như fit một lượt', () => {
    const all = [hang(0, 0, 500, 4000), hang(1, 100, 2100, 300), hang(2, 2100, 3000, 100)]
    const mot = khopThoiLuong(all)
    const a = khopThoiLuong([all[0] as DauVao], { batDauMsSau: 100 })
    const b = khopThoiLuong(all.slice(1), { truoc: a[0] as DauRa, batDauMsSau: undefined })
    expect((b[0] as DauRa).heSo).toBe(1.5)
    expect((b[0] as DauRa).tocDoVideo).toBe(0.75)
    expect([...a, ...b]).toEqual(mot)
  })

  it('hàng cuối bảng vẫn dùng ketThucMs khi không có batDauMsSau', () => {
    const row = hang(0, 0, 1050, 2000)
    expect(khopThoiLuong([row], { batDauMsSau: undefined })).toEqual(khopThoiLuong([row]))
    // batDauMsSau overrides ketThucMs: a looser next start gives more budget.
    const rong = khopThoiLuong([row], { batDauMsSau: 2500 })[0] as DauRa
    expect(rong.heSo).toBe(1)
  })
})
