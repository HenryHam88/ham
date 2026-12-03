/**
 * 子代理设置读写（~/.proma/subagents.json，原子写）
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SubagentSettings } from '@proma/shared'
import { getConfigDir } from '../config-paths'
import { writeJsonFileAtomic } from '../safe-file'
import { applySettingsPatch, DEFAULT_SUBAGENT_SETTINGS, normalizeSubagentSettings } from './settings-core'

function filePath(): string { return join(getConfigDir(), 'subagents.json') }

let cache: SubagentSettings | null = null

export function readSubagentSettings(): SubagentSettings {
  if (cache) return cache
  const p = filePath()
  if (!existsSync(p)) return (cache = structuredClone(DEFAULT_SUBAGENT_SETTINGS))
  try {
    cache = normalizeSubagentSettings(JSON.parse(readFileSync(p, 'utf-8')))
  } catch (error) {
    console.error('[子代理] 读取设置失败，使用默认值:', error)
    cache = structuredClone(DEFAULT_SUBAGENT_SETTINGS)
  }
  return cache
}

export function updateSubagentSettings(patch: unknown): SubagentSettings {
  const next = applySettingsPatch(readSubagentSettings(), patch)
  writeJsonFileAtomic(filePath(), next)
  cache = next
  return next
}

/** 测试用：清除缓存 */
export function resetSubagentSettingsCache(): void { cache = null }
