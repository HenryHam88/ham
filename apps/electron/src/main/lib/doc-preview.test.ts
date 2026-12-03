import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { convertDocumentToHtml, parseCsv, decodeText, DocPreviewError } from './doc-preview'

const F = (name: string) => join(import.meta.dir, '__fixtures__/docs', name)

describe('doc-preview with real sample files', () => {
  test('legacy .doc → document text (Chinese preserved)', async () => {
    const r = await convertDocumentToHtml(F('sample.doc'))
    expect(r.kind).toBe('document')
    expect(r.html).toContain('不定积分知识点')
    expect(r.html).toContain('换元积分法')
    expect(r.html).toContain('仅提取了文字')
  })
  test('legacy .xls → table with all sheets, formulas evaluated, quotes/commas intact', async () => {
    const r = await convertDocumentToHtml(F('sample.xls'))
    expect(r.kind).toBe('spreadsheet')
    expect(r.html).toContain('<h3>成绩</h3>')
    expect(r.html).toContain('<h3>Sheet2</h3>')
    expect(r.html).toContain('张三')
    expect(r.html).toContain('含,逗号')
    expect(r.text).toContain('185')
  })
  test('legacy .ppt → slides with titles and bullets', async () => {
    const r = await convertDocumentToHtml(F('sample.ppt'))
    expect(r.kind).toBe('presentation')
    expect((r.html.match(/class="office-slide"/g) ?? []).length).toBe(3)
    expect(r.html).toContain('第1页 标题 Slide')
    expect(r.html).toContain('要点二：换元法')
    expect(r.html).toContain('第3页')
  })
  test('.ods → table', async () => {
    const r = await convertDocumentToHtml(F('sample.ods'))
    expect(r.html).toContain('张三'); expect(r.html).toContain('alpha')
  })
  test('.rtf → text', async () => {
    const r = await convertDocumentToHtml(F('sample.rtf'))
    expect(r.html).toContain('不定积分知识点')
    expect(r.html).not.toContain('\\par')
  })
  test('.odt → headings, paragraphs and tables kept', async () => {
    const r = await convertDocumentToHtml(F('sample.odt'))
    expect(r.html).toMatch(/<h1>[^<]*基本积分公式/)
    expect(r.html).toContain('<table>')
    expect(r.html).toContain('单元22')
    expect(r.html).toContain('换元积分法')
  })
  test('.epub → chapters in reading order', async () => {
    const r = await convertDocumentToHtml(F('sample.epub'))
    expect(r.kind).toBe('document')
    expect(r.html).toContain('不定积分知识点')
    expect(r.html).toContain('换元积分法')
  })
  test('.csv → table; quotes, embedded commas and header row', async () => {
    const r = await convertDocumentToHtml(F('sample.csv'))
    expect(r.html).toContain('<td>含,逗号</td>')
    expect(r.html).toContain('<td>引号&quot;测试&quot;</td>')
    expect(r.html).toContain('<td>姓名</td>')
  })
})

describe('doc-preview edge cases', () => {
  test('parseCsv: CRLF, BOM-less quotes, trailing newline, limits', () => {
    expect(parseCsv('a,b\r\n"x,1","y""2"\r\n', ',').rows).toEqual([['a', 'b'], ['x,1', 'y"2']])
    const big = Array.from({ length: 50 }, (_, i) => `${i},${i}`).join('\n')
    const r = parseCsv(big, ',', 10, 1)
    expect(r.rows.length).toBe(10); expect(r.truncatedRows).toBe(true); expect(r.truncatedCols).toBe(true)
  })
  test('decodeText: utf-8 BOM and GB18030', () => {
    expect(decodeText(Buffer.from([0xef, 0xbb, 0xbf, 0x61]))).toBe('a')
    expect(decodeText(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))).toBe('中文')
  })
  test('semicolon csv is auto-detected', async () => {
    const d = mkdtempSync(join(tmpdir(), 'docprev-')); const p = join(d, 'x.csv'); writeFileSync(p, 'a;b;c\n1;2;3\n')
    expect((await convertDocumentToHtml(p)).text).toBe('a\tb\tc\n1\t2\t3')
  })
  test('corrupt files give an accurate message, not "too large"', async () => {
    const d = mkdtempSync(join(tmpdir(), 'docprev-'))
    for (const ext of ['xls', 'ppt', 'odt', 'epub', 'doc']) {
      const p = join(d, `bad.${ext}`); writeFileSync(p, 'this is not a real document')
      const err = await convertDocumentToHtml(p).then(() => null, (e) => e as Error)
      expect(err).toBeInstanceOf(DocPreviewError)
      expect(err!.message).not.toContain('过大')
    }
  })
  test('empty / missing files', async () => {
    const d = mkdtempSync(join(tmpdir(), 'docprev-')); const p = join(d, 'e.csv'); writeFileSync(p, '')
    await expect(convertDocumentToHtml(p)).rejects.toThrow('空')
    await expect(convertDocumentToHtml(join(d, 'nope.xls'))).rejects.toThrow('不存在')
  })
  test('ppt copy via different extension case still works', async () => {
    const d = mkdtempSync(join(tmpdir(), 'docprev-')); const p = join(d, 'UP.PPT'); copyFileSync(F('sample.ppt'), p)
    expect((await convertDocumentToHtml(p)).kind).toBe('presentation')
  })
})
