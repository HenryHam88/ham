/**
 * Python 数据分析后端：已安装可选 Python 包时启用，运行 analyze.py（pandas / scipy / matplotlib），
 * 图表除了 ChartSpec（界面里用 SVG 画）外还带 matplotlib 生成的 PNG（Word 导出直接用）。
 * 失败时由 analysis.ts 自动回退内置 TypeScript 引擎。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AnalysisResult } from '@proma/shared'
import type { AnalysisBackend } from '../analysis'
// analyze.py 的内容内联在 analyze-script.ts（由 gen-script.ts 生成，测试校验两者一致），打包后不依赖额外文件
import { ANALYZE_PY } from './analyze-script'

export function createPythonBackend(opts: { python: () => string | null; timeoutMs?: number; env?: Record<string, string> }): AnalysisBackend {
  return {
    id: 'python',
    available: async () => { const p = opts.python(); return !!p && existsSync(p) },
    async analyze(input) {
      const py = opts.python()
      if (!py) throw new Error('Python 未安装')
      const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'proma-py-'))
      try {
        const script = join(dir, 'analyze.py')
        writeFileSync(script, ANALYZE_PY)
        const job = join(dir, 'job.json')
        writeFileSync(job, JSON.stringify({ files: input.files, out_dir: join(dir, 'out'), question: input.question }))
        const stdout = await run(py, [script, job], { ...process.env, ...opts.env, MPLBACKEND: 'Agg', MPLCONFIGDIR: join(dir, 'mpl'), PYTHONDONTWRITEBYTECODE: '1' }, opts.timeoutMs ?? 180_000, input.signal)
        const line = stdout.trim().split('\n').pop() ?? ''
        const r = JSON.parse(line) as Omit<AnalysisResult, 'narrative'> & { charts: (AnalysisResult['charts'][number] & { png?: string })[] }
        // PNG 转为 base64 内联（临时目录随后删除）
        for (const c of r.charts) { if (c.png) { try { c.png = readFileSync(c.png).toString('base64') } catch { delete c.png } } }
        return r
      } finally { rmSync(dir, { recursive: true, force: true }) }
    },
  }
}

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((res, rej) => {
    const c = spawn(bin, args, { env })
    let out = '', err = ''
    const kill = (): void => { c.kill('SIGKILL') }
    const t = setTimeout(kill, timeoutMs)
    signal?.addEventListener('abort', kill, { once: true })
    c.stdout.on('data', (b: Buffer) => { out += b }); c.stderr.on('data', (b: Buffer) => { err += b })
    c.on('error', (e) => { clearTimeout(t); rej(new Error(`无法启动 Python：${e.message}`)) })
    c.on('close', (code) => {
      clearTimeout(t); signal?.removeEventListener('abort', kill)
      if (signal?.aborted) rej(new Error('已取消'))
      else if (code === 0) res(out)
      else rej(new Error(`Python 分析出错：${err.trim().split('\n').slice(-3).join(' ').slice(0, 400) || `退出码 ${code}`}`))
    })
  })
}
