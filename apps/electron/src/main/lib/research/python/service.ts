/**
 * Python 可选包的运行时服务：按平台选清单、确定安装位置，挂上分析后端。
 * 安卓：安装到 $PREFIX 的上一级（/data/data/ai.proma.android）。其它平台默认不支持
 * （桌面用户可自备 Python：设置 PROMA_RESEARCH_PYTHON=/path/to/python3 直接启用 Python 后端）。
 * 测试：PROMA_RESEARCH_PYTHON_ROOT=<目录> + PROMA_RESEARCH_PYTHON_REPO=<mock 仓库>。
 */
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { setPythonBackend } from '../analysis'
import { createPythonBackend } from './backend'
import { PythonInstaller, type PythonPlan, type PythonStatus } from './installer'
import planAarch64 from './termux-plan-aarch64.json'
import planX64 from './termux-plan-x86_64.json'

let installer: PythonInstaller | null = null
let unsupported: PythonStatus | null = null

export function initPythonService(cacheDir: string, emit: (s: PythonStatus) => void): void {
  const plan = (process.arch === 'x64' ? planX64 : planAarch64) as unknown as PythonPlan
  const external = process.env.PROMA_RESEARCH_PYTHON
  const root = process.env.PROMA_RESEARCH_PYTHON_ROOT || (process.env.PROMA_ANDROID === '1' && process.env.PREFIX ? dirname(process.env.PREFIX) : '')
  if (root && (process.arch === 'arm64' || process.arch === 'x64' || process.env.PROMA_RESEARCH_PYTHON_ROOT)) {
    installer = new PythonInstaller({ root, cacheDir: join(cacheDir, 'python'), plan, repo: process.env.PROMA_RESEARCH_PYTHON_REPO || undefined, emit, binDir: process.env.PREFIX ? join(process.env.PREFIX, 'bin') : undefined })
  } else {
    unsupported = { state: external && existsSync(external) ? 'installed' : 'not-installed', supported: false, version: external ? 'external' : undefined, downloadBytes: plan.downloadBytes, installBytes: 0, done: 0, total: 0, packagesDone: 0, packagesTotal: 0, cachedBytes: 0 }
  }
  setPythonBackend(createPythonBackend({ python: () => (external && existsSync(external) ? external : installer?.isInstalled() ? installer.python : null) }))
}

export function pythonInstaller(): PythonInstaller | null { return installer }
export function pythonStatus(): PythonStatus {
  if (installer) return installer.getStatus()
  return unsupported ?? { state: 'not-installed', supported: false, downloadBytes: 0, installBytes: 0, done: 0, total: 0, packagesDone: 0, packagesTotal: 0, cachedBytes: 0 }
}
