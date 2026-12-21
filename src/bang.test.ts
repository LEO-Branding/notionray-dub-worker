import { describe, expect, it } from 'vitest'
import { docBangCuoi, sinhBang } from './bang.js'

describe('bang', () => {
  it('sinhBang escape | và xuống dòng, en dash, một chữ số thập phân', () => {
    const md = sinhBang([{ i: 0, batDauMs: 0, ketThucMs: 4249, goc: 'a | b\nc', viet: 'x' }])
    expect(md).toBe('## Phụ đề\n\n| Thời gian | Gốc | Tiếng Việt |\n| --- | --- | --- |\n| 00:00.0–00:04.2 | a \\| b c | x |\n')
  })
  it('docBangCuoi: bảng CUỐI sau fence youtube đúng videoId, bỏ bảng trước fence, bỏ dòng thời gian hỏng, unescape \\|', () => {
    const md = ['| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |', '| 00:00–00:01 | before | trước |', '',
      '```youtube', '{"url":"u","videoId":"dQw4w9WgXcQ"}', '```', '',
      '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |', '| 00:00–00:01 | old | cũ |', '',
      '| A | B |', '| --- | --- |', '| 1 | 2 |', '',
      '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |', '| 00:00.0–00:04.2 | Hello \\| hi | Xin chào |', '| xx | bad | hỏng |', '| 00:04.2–00:06.0 | Bye |  |'].join('\n')
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([
      { i: 0, batDauMs: 0, ketThucMs: 4200, goc: 'Hello | hi', viet: 'Xin chào' },
      { i: 1, batDauMs: 4200, ketThucMs: 6000, goc: 'Bye', viet: '' },
    ])
    expect(docBangCuoi(md, 'AAAAAAAAAAA')).toBeNull()
    expect(docBangCuoi('no fence', 'dQw4w9WgXcQ')).toBeNull()
  })
  // Exact bytes from the app's exporter (NotionRay `exportBlocksToMarkdown`, BlockNote 0.52.1)
  // after a Shift+Enter inside the Việt cell of row 1: the row is split at `\` + newline and the
  // remaining cells continue on the next line; cells are space-padded to the column width.
  it('docBangCuoi: ngắt dòng cứng trong ô (`\\` cuối dòng) nối lại thành khoảng trắng, các dòng sau KHÔNG bị mất', () => {
    const md = '```youtube\n{"videoId":"dQw4w9WgXcQ"}\n```\n\n## Phụ đề\n\n' +
      '| Thời gian       | Gốc           | Tiếng Việt         |\n' +
      '| --------------- | ------------- | ------------------ |\n' +
      '| 00:00.0–00:01.0 | Hello         | Xin chào\\\nthế giới |\n' +
      '| 00:01.0–00:02.0 | Bye           | Tạm biệt           |\n' +
      '| 00:02.0–00:03.0 | Again \\| more | Lại nữa            |\n'
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([
      { i: 0, batDauMs: 0, ketThucMs: 1000, goc: 'Hello', viet: 'Xin chào thế giới' },
      { i: 1, batDauMs: 1000, ketThucMs: 2000, goc: 'Bye', viet: 'Tạm biệt' },
      { i: 2, batDauMs: 2000, ketThucMs: 3000, goc: 'Again | more', viet: 'Lại nữa' },
    ])
  })

  it('docBangCuoi: hai ngắt dòng cứng liên tiếp và ngắt trong ô Gốc đều nối lại; `\\\\` chẵn cuối dòng là gạch chéo thật, không nối', () => {
    const md = ['```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '',
      '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | one\\', 'two\\', 'three | a\\', 'b |',
      '| 00:01.0–00:02.0 | dir C:\\\\ | x |',
      '| 00:02.0–00:03.0 | last | cuối |'].join('\n')
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([
      { i: 0, batDauMs: 0, ketThucMs: 1000, goc: 'one two three', viet: 'a b' },
      { i: 1, batDauMs: 1000, ketThucMs: 2000, goc: 'dir C:\\', viet: 'x' },
      { i: 2, batDauMs: 2000, ketThucMs: 3000, goc: 'last', viet: 'cuối' },
    ])
  })

  // `\|` is what the app's importer honours (verified against NotionRay's server bundle:
  // `| a\|b | v |` → cells `a|b`, `v`; `| \| | v |` → `|`, `v`; `| x | Việt \| nam |` → `Việt | nam`).
  it('docBangCuoi: `\\|` ở mọi vị trí trong ô (sát chữ, đầu ô, cuối ô, ô Việt) đều là ký tự `|`', () => {
    const md = ['```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '',
      '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | a\\|b | v |',
      '| 00:01.0–00:02.0 | \\| | v\\| |',
      '| 00:02.0–00:03.0 | x | Việt \\| nam |'].join('\n')
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([
      { i: 0, batDauMs: 0, ketThucMs: 1000, goc: 'a|b', viet: 'v' },
      { i: 1, batDauMs: 1000, ketThucMs: 2000, goc: '|', viet: 'v|' },
      { i: 2, batDauMs: 2000, ketThucMs: 3000, goc: 'x', viet: 'Việt | nam' },
    ])
  })

  it('docBangCuoi: fence youtube CUỐI cùng khớp videoId thắng — bảng nằm giữa hai fence bị bỏ', () => {
    const bang = (viet: string): string[] => ['| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |', `| 00:00.0–00:01.0 | g | ${viet} |`]
    const md = ['```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '', ...bang('giữa'), '',
      '```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '', ...bang('sau')].join('\n')
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([{ i: 0, batDauMs: 0, ketThucMs: 1000, goc: 'g', viet: 'sau' }])
    // Only the last fence matters even when it has no table after it.
    const mdRong = ['```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '', ...bang('giữa'), '', '```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```'].join('\n')
    expect(docBangCuoi(mdRong, 'dQw4w9WgXcQ')).toBeNull()
  })

  it('docBangCuoi: bỏ escape của remark (\\* \\_ \\[ \\] \\` \\& \\\\) để TTS không đọc dấu gạch chéo', () => {
    const md = ['```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '',
      '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | 2 \\* 3 \\_x\\_ \\[a\\] \\`b\\` R\\&D C:\\\\dir \\| ok | Hai \\* ba |'].join('\n')
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([
      { i: 0, batDauMs: 0, ketThucMs: 1000, goc: '2 * 3 _x_ [a] `b` R&D C:\\dir | ok', viet: 'Hai * ba' },
    ])
  })

  it('docBangCuoi: bỏ escape của MỌI ASCII punctuation remark có thể sinh (\\~ \\< \\! \\# \\+ \\-), chữ/số sau `\\` giữ nguyên', () => {
    const md = ['```youtube', '{"videoId":"dQw4w9WgXcQ"}', '```', '',
      '| Thời gian | Gốc | Tiếng Việt |', '| --- | --- | --- |',
      '| 00:00.0–00:01.0 | a \\~ b \\<tag\\> \\!\\[x\\] \\# 1 \\+ 2 \\- 3 \\n | \\- gạch đầu dòng |'].join('\n')
    expect(docBangCuoi(md, 'dQw4w9WgXcQ')).toEqual([
      { i: 0, batDauMs: 0, ketThucMs: 1000, goc: 'a ~ b <tag> ![x] # 1 + 2 - 3 \\n', viet: '- gạch đầu dòng' },
    ])
  })

  // yt-dlp emits 10–99 ms cues; after rounding to 0.1 s start == end, and docKhoang (both here
  // and in the app) drops such a row — every later `i` shifts and the dub loses a sentence.
  it('round-trip sinhBang → docBangCuoi giữ đủ dòng và đúng `i` kể cả dòng < 100 ms', () => {
    const doan = [
      { i: 0, batDauMs: 4250, ketThucMs: 4340, goc: 'a', viet: 'b' },
      { i: 1, batDauMs: 5000, ketThucMs: 5010, goc: 'c', viet: 'd' },
      { i: 2, batDauMs: 5049, ketThucMs: 5099, goc: 'e', viet: 'f' },
      { i: 3, batDauMs: 6000, ketThucMs: 7000, goc: 'g', viet: 'h' },
    ]
    const md = '```youtube\n{"videoId":"dQw4w9WgXcQ"}\n```\n\n' + sinhBang(doan)
    const doc = docBangCuoi(md, 'dQw4w9WgXcQ')
    expect(doc?.map((d) => [d.i, d.goc, d.viet])).toEqual(doan.map((d) => [d.i, d.goc, d.viet]))
    for (const d of doc ?? []) expect(d.ketThucMs).toBeGreaterThan(d.batDauMs)
    expect(md).toContain('| 00:04.3–00:04.4 |')
    expect(md).toContain('| 00:05.0–00:05.1 |')
  })
})
