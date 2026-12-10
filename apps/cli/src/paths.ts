/**
 * 会话存储路径解析（electron-free）。
 *
 * HAM 主进程用 config-paths.ts 里的 getConfigDir()，其中通过 require('electron')
 * 判断 isPackaged 来在 .proma / .proma-dev 间切换——CLI 没有 electron 运行时，
 * 因此这里独立实现一份等价逻辑：
 *   - 桌面默认 ~/.ham（PROMA_DEV=1 → ~/.ham-dev）；安卓（PROMA_ANDROID=1）为 ~/.proma
 *   - ~/.ham 不存在而 ~/.proma 存在时回退到 ~/.proma
 *   - 显式 configDir 覆盖（CLI 的 --config-dir）优先级最高
 *
 * 与 config-paths.ts 的目录布局保持一致：
 *   <configDir>/agent-sessions.json        会话索引
 *   <configDir>/agent-sessions/<id>.jsonl   单会话消息
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export interface PathOptions {
  /** 显式指定配置目录（绝对路径）。优先级最高。 */
  configDir?: string
  /** 使用开发目录 .proma-dev（等价于 PROMA_DEV=1）。 */
  dev?: boolean
}

export function resolveConfigDir(opts: PathOptions = {}): string {
  if (opts.configDir) return opts.configDir
  const useDev = opts.dev || process.env.PROMA_DEV === '1'
  const home = homedir()
  // 桌面版 HAM 使用 ~/.ham；安卓本地版沿用 ~/.proma。
  // 没有 ~/.ham 但有 ~/.proma（安卓或旧数据）时回退到 ~/.proma。
  if (process.env.PROMA_ANDROID === '1') return join(home, useDev ? '.proma-dev' : '.proma')
  const ham = join(home, useDev ? '.ham-dev' : '.ham')
  const legacy = join(home, useDev ? '.proma-dev' : '.proma')
  if (!existsSync(ham) && existsSync(legacy)) return legacy
  return ham
}

export function getSessionsIndexPath(opts: PathOptions = {}): string {
  return join(resolveConfigDir(opts), 'agent-sessions.json')
}

export function getSessionsDir(opts: PathOptions = {}): string {
  return join(resolveConfigDir(opts), 'agent-sessions')
}

export function getSessionMessagesPath(id: string, opts: PathOptions = {}): string {
  return join(getSessionsDir(opts), `${id}.jsonl`)
}
