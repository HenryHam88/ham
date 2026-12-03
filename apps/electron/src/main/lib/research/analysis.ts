/**
 * 数据分析后端接口：内置 TypeScript 统计引擎（默认，永远可用）；
 * 安装了可选的 Python 科学计算包时，由 Python 后端执行 pandas / scipy / matplotlib 脚本（python-backend.ts）。
 */
import { readFileSync } from 'node:fs'
import type { AnalysisResult } from '@proma/shared'
import { analyzeTable, parseDelimited, tableFromObjects, type Table } from './stats'

export interface AnalysisInput { files: { name: string; path: string }[]; question: string; signal?: AbortSignal }
export interface AnalysisBackend {
  readonly id: 'builtin' | 'python'
  available(): Promise<boolean>
  analyze(input: AnalysisInput): Promise<Omit<AnalysisResult, 'narrative'>>
}

export async function loadTable(name: string, path: string): Promise<Table | null> {
  const lower = name.toLowerCase()
  if (/\.(csv|tsv|txt)$/.test(lower)) return parseDelimited(readFileSync(path, 'utf8'), name)
  if (lower.endsWith('.json')) {
    const j = JSON.parse(readFileSync(path, 'utf8')) as unknown
    const list = Array.isArray(j) ? j : Array.isArray((j as { data?: unknown }).data) ? (j as { data: unknown[] }).data : null
    return list ? tableFromObjects(name, list as Record<string, unknown>[]) : null
  }
  if (/\.xlsx?$/.test(lower)) {
    const XLSX = await import('xlsx')
    const wb = XLSX.read(readFileSync(path), { type: 'buffer' })
    const sheet = wb.Sheets[wb.SheetNames[0]!]
    return sheet ? parseDelimited(XLSX.utils.sheet_to_csv(sheet), name) : null
  }
  return null
}

export const builtinBackend: AnalysisBackend = {
  id: 'builtin',
  available: async () => true,
  async analyze(input) {
    const out: Omit<AnalysisResult, 'narrative'> = { engine: 'builtin', datasets: [], tests: [], charts: [], warnings: [] }
    for (const f of input.files) {
      try {
        const t = await loadTable(f.name, f.path)
        if (!t) { out.warnings.push(`「${f.name}」不是可分析的表格（支持 CSV、TSV、Excel、JSON 数组）`); continue }
        const a = analyzeTable(t)
        out.datasets.push(a.dataset); out.tests.push(...a.tests); out.charts.push(...a.charts); out.warnings.push(...a.warnings)
      } catch (e) {
        out.warnings.push(`读取「${f.name}」失败：${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return out
  },
}

let pythonBackend: AnalysisBackend | null = null
export function setPythonBackend(b: AnalysisBackend | null): void { pythonBackend = b }

/** 选择后端：Python 已安装且可用 → Python；否则内置引擎。Python 失败时自动回退内置引擎。 */
export async function runAnalysis(input: AnalysisInput): Promise<Omit<AnalysisResult, 'narrative'> & { fallbackReason?: string }> {
  if (pythonBackend && await pythonBackend.available().catch(() => false)) {
    try { return await pythonBackend.analyze(input) } catch (e) {
      const r = await builtinBackend.analyze(input)
      return { ...r, fallbackReason: `Python 分析失败，已改用内置统计引擎：${e instanceof Error ? e.message : String(e)}` }
    }
  }
  return builtinBackend.analyze(input)
}
