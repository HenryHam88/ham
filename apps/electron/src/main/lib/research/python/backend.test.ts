import { describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPythonBackend } from './backend'
import { ANALYZE_PY } from './analyze-script'
import { runAnalysis, setPythonBackend } from '../analysis'

const PY = process.env.PROMA_TEST_PYTHON ?? '/tmp/rx-venv/bin/python'

describe('Python 分析后端', () => {
  test('内联脚本与 analyze.py 一致', () => {
    expect(ANALYZE_PY).toBe(readFileSync(join(import.meta.dir, 'analyze.py'), 'utf8'))
  })
  test.skipIf(!existsSync(PY))('pandas / scipy / matplotlib：检验、图表 PNG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pyb-'))
    const csv = 'county,region,rain,yield\n' + Array.from({ length: 30 }, (_, i) => `c${i},${['north', 'south', 'east'][i % 3]},${400 + i * 10},${(4 + i * 0.12 + (i % 3) * 0.3).toFixed(2)}`).join('\n')
    writeFileSync(join(dir, 'y.csv'), csv)
    const b = createPythonBackend({ python: () => PY })
    expect(await b.available()).toBe(true)
    const r = await b.analyze({ files: [{ name: 'y.csv', path: join(dir, 'y.csv') }], question: '' })
    expect(r.engine).toBe('python')
    expect(r.datasets[0]!.rows).toBe(30)
    const pear = r.tests.find((t) => t.kind === 'pearson')!
    expect(pear.statistic).toBeGreaterThan(0.95)
    expect(r.tests.some((t) => t.kind === 'anova')).toBe(true)
    expect(r.charts.length).toBeGreaterThanOrEqual(2)
    expect(Buffer.from(r.charts[0]!.png!, 'base64').subarray(1, 4).toString()).toBe('PNG')
    // 经 runAnalysis 选择 Python 后端
    setPythonBackend(b)
    expect((await runAnalysis({ files: [{ name: 'y.csv', path: join(dir, 'y.csv') }], question: '' })).engine).toBe('python')
    // Python 崩溃 → 回退内置引擎
    setPythonBackend(createPythonBackend({ python: () => '/bin/false' }))
    const fb = await runAnalysis({ files: [{ name: 'y.csv', path: join(dir, 'y.csv') }], question: '' })
    expect(fb.engine).toBe('builtin'); expect(fb.fallbackReason).toContain('Python')
    setPythonBackend(null)
  }, 120000)
})
