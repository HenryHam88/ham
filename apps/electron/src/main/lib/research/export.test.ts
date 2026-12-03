import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import AdmZip from 'adm-zip'
import { setup, waitIdle } from './__mocks__/harness'
import { exportManuscript, setResearchPdfRenderer, loadDocForTest, toHtml } from './export'
import { installDefaultPdfRenderer } from './pdf-renderers'

async function finished() {
  const { store, engine } = setup()
  const p = store.createProject({ title: '', topic: '深度学习在作物估产中的应用', runMode: 'auto', manuscriptType: 'review', citationStyle: 'gbt7714', budgetTokens: 0 })
  const csv = 'county,rain,yield\n' + Array.from({ length: 20 }, (_, i) => `c${i},${400 + i * 10},${(4 + i * 0.12 + (i % 3) * 0.1).toFixed(2)}`).join('\n')
  const att = store.addAttachment(p.id, { filename: 'yield.csv', mediaType: 'text/csv', data: Buffer.from(csv) })
  const proj = store.getProject(p.id)!; proj.attachments.push(att); store.saveProject(proj)
  engine.start(p.id)
  await waitIdle(engine, p.id)
  expect(store.getProject(p.id)!.status).toBe('done')
  return { store, id: p.id }
}

describe('文稿导出', () => {
  test('Markdown / LaTeX / Word / PDF', async () => {
    const { store, id } = await finished()
    const md = await exportManuscript(store, id, 'md', {})
    const mdText = readFileSync(md.path, 'utf8')
    expect(mdText).toContain('# 深度学习作物估产研究')
    expect(mdText).toContain('参考文献')
    expect(mdText).not.toContain('ghost2021soil')
    expect(mdText).not.toContain('[@')
    expect(mdText).toMatch(/\[\d+(?:[-,–]\d+)*\]/)
    expect(mdText).toContain('<svg')

    const tex = await exportManuscript(store, id, 'tex', {})
    const zip = new AdmZip(tex.path)
    expect(zip.getEntries().map((e) => e.entryName).sort()).toEqual(['README.txt', 'main.tex', 'references.bib'])
    const main = zip.readAsText('main.tex')
    expect(main).toContain('\\documentclass[UTF8,a4paper,12pt]{ctexart}')
    expect(main).toMatch(/\\cite\{[a-z]/)
    expect(main).not.toContain('ghost2021soil')
    const bib = zip.readAsText('references.bib')
    for (const k of [...main.matchAll(/\\cite\{([^}]+)\}/g)].flatMap((m) => m[1]!.split(','))) expect(bib).toContain(`{${k},`)

    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64').toString('base64')
    const doc = loadDocForTest(store, id)
    const chartPngs = Object.fromEntries(doc.charts.map((c) => [c.id, png]))
    const docx = await exportManuscript(store, id, 'docx', { chartPngs })
    const dz = new AdmZip(docx.path)
    const xml = dz.readAsText('word/document.xml')
    expect(xml).toContain('深度学习作物估产研究')
    expect(xml).toContain('w:pStyle w:val="Heading1"')
    expect(xml).not.toContain('@')
    if (doc.charts.length) expect(dz.getEntry('word/media/chart1.png')).toBeTruthy()
    expect(dz.readAsText('[Content_Types].xml')).toContain('wordprocessingml.document.main+xml')

    setResearchPdfRenderer(null)
    await expect(exportManuscript(store, id, 'pdf', {})).rejects.toThrow('PDF')
    const html = toHtml(doc)
    expect(html).toContain('<ol class="refs">')
    if (existsSync('/usr/bin/google-chrome')) {
      process.env.PROMA_RESEARCH_PDF_CHROME = '/usr/bin/google-chrome'
      await installDefaultPdfRenderer()
      const pdf = await exportManuscript(store, id, 'pdf', {})
      expect(readFileSync(pdf.path).subarray(0, 5).toString()).toBe('%PDF-')
      expect(pdf.size).toBeGreaterThan(5000)
      console.log('PDF', pdf.path, pdf.size)
    }
  }, 60000)
})
