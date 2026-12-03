import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { anova, chiSquare, chiRightP, fRightP, parseDelimited, pearson, tTwoSidedP, welchT, analyzeTable } from './stats'
import { runAnalysis, setPythonBackend } from './analysis'

describe('分布函数（对照 scipy 数值）', () => {
  test('t / F / χ²', () => {
    expect(tTwoSidedP(2.0, 10)).toBeCloseTo(0.07339, 4)
    expect(tTwoSidedP(0, 5)).toBeCloseTo(1, 6)
    expect(fRightP(3.0, 2, 20)).toBeCloseTo(0.07258, 4)
    expect(chiRightP(3.84146, 1)).toBeCloseTo(0.05, 4)
    expect(chiRightP(11.0705, 5)).toBeCloseTo(0.05, 4)
  })
})

describe('检验', () => {
  test('Pearson', () => {
    const r = pearson([1, 2, 3, 4, 5], [2, 4, 5, 4, 5])
    expect(r.r).toBeCloseTo(0.7746, 4)
    expect(r.p).toBeCloseTo(0.1240, 3)
  })
  test('Welch t', () => {
    const w = welchT([20.1, 22.3, 19.8, 21.5, 23.0], [18.2, 17.9, 19.1, 18.5, 17.0])
    expect(w.t).toBeCloseTo(4.5200, 3) // 手算：均值 21.34 vs 18.14，SE 0.70796
    expect(w.p).toBeLessThan(0.01)
  })
  test('ANOVA / 卡方', () => {
    const a = anova([[1, 2, 3], [4, 5, 6], [7, 8, 9]])
    expect(a.f).toBeCloseTo(27, 6)
    expect(a.p).toBeCloseTo(0.001, 3)
    const c = chiSquare([[10, 20], [30, 40]])
    expect(c.chi2).toBeCloseTo(0.7937, 3)
  })
})

describe('表格解析与自动分析', () => {
  const csv = 'region,rain_mm,temp,yield\n"North, A",500,20,6.1\nNorth,520,21,6.4\nSouth,300,26,4.2\nSouth,310,27,4.0\nNorth,480,19,5.9\nSouth,290,28,3.8\nNorth,510,20,6.2\nSouth,NA,27,4.1\n'
  test('引号、缺失值、类型推断', () => {
    const t = parseDelimited(csv, 'y.csv')
    expect(t.rows[0]![0]).toBe('North, A')
    expect(t.rows[7]![1]).toBeNull()
    const a = analyzeTable(t)
    expect(a.dataset.columns.find((c) => c.name === 'yield')!.kind).toBe('numeric')
    expect(a.dataset.columns.find((c) => c.name === 'region')!.kind).toBe('categorical')
    expect(a.tests.some((x) => x.kind === 'pearson')).toBe(true)
    expect(a.tests.some((x) => x.kind === 'linear-regression')).toBe(true)
    expect(a.charts.map((c) => c.type)).toContain('histogram')
  })
  test('分析接口：Python 失败自动回退内置引擎', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ana-')); const p = join(d, 'y.csv'); writeFileSync(p, csv)
    setPythonBackend({ id: 'python', available: async () => true, analyze: async () => { throw new Error('ImportError: numpy') } })
    const r = await runAnalysis({ files: [{ name: 'y.csv', path: p }], question: '' })
    expect(r.engine).toBe('builtin')
    expect(r.fallbackReason).toContain('numpy')
    setPythonBackend(null)
    const r2 = await runAnalysis({ files: [{ name: 'notes.pdf', path: p }], question: '' })
    expect(r2.warnings[0]).toContain('不是可分析的表格')
  })
})
