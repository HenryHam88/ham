import { describe, expect, mock, test } from 'bun:test'
import { join } from 'node:path'
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

// 复刻安卓：打包态 + resources/officecli/officecli 包装脚本存在但退出 127（未安装 Ubuntu 环境）
const res = mkdtempSync(join(tmpdir(), 'office-res-'))
mkdirSync(join(res, 'officecli'))
writeFileSync(join(res, 'officecli/officecli'), '#!/bin/sh\nexit 127\n')
chmodSync(join(res, 'officecli/officecli'), 0o755)
;(process as unknown as { resourcesPath: string }).resourcesPath = res
mock.module('electron', () => ({ app: { isPackaged: true, getPath: () => tmpdir() } }))
const { convertOfficeToHtml } = await import('./file-preview-service')

const F = (n: string) => join(import.meta.dir, '__fixtures__/docs', n)

// 安卓上 OfficeCLI 不可用（退出 127）→ 走内置解析器：mammoth（docx）、adm-zip + xmldom（xlsx / pptx）
describe('docx / xlsx / pptx built-in preview (the Android path)', () => {
  test('docx via mammoth: headings, paragraphs, table', async () => {
    const r = await convertOfficeToHtml(F('sample.docx'))
    expect(r?.kind).toBe('document')
    expect(r?.html).toMatch(/<h1[^>]*>[^<]*不定积分知识点/)
    expect(r?.html).toContain('<table>')
    expect(r?.html).toContain('分部积分法')
  })
  test('xlsx: both sheets, evaluated values', async () => {
    const r = await convertOfficeToHtml(F('sample.xlsx'))
    expect(r?.kind).toBe('spreadsheet')
    expect(r?.html).toContain('成绩'); expect(r?.html).toContain('Sheet2'); expect(r?.html).toContain('张三')
  })
  test('pptx: three slides with text', async () => {
    const r = await convertOfficeToHtml(F('sample.pptx'))
    expect(r?.kind).toBe('presentation')
    expect((r?.html.match(/class="office-slide"/g) ?? []).length).toBe(3)
    expect(r?.html).toContain('要点一：不定积分')
  })
})
