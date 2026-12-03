/**
 * 子代理设置：默认值与归一化（纯逻辑，便于单测）。
 *
 * 并发规则：
 *  - 轻量 1–500，默认 8；完整默认 4，未开全力模式时最多 16。
 *  - 全力模式：两种都可手动拉到 500（硬上限），不自适应降速，不弹 50+ 确认。
 */
import {
  SUBAGENT_FULL_DEFAULT_CAP,
  SUBAGENT_HARD_MAX,
  type SubagentModelRef,
  type SubagentSettings,
} from '@proma/shared'

export const DEFAULT_SUBAGENT_SETTINGS: SubagentSettings = {
  enabled: true,
  lightConcurrency: 8,
  fullConcurrency: 4,
  fullPower: false,
  fullPowerWarned: false,
  adaptive: true,
  model: null,
  qa: { enabled: true, model: null, sampleRate: 0.3, maxRedo: 2 },
  watchdog: {
    enabled: true,
    stuckSeconds: 120,
    timeoutMinutes: 15,
    perTaskTokenBudget: 400_000,
    burnRatePerMinute: 0,
    runTokenBudget: 0,
  },
  debate: false,
  maxTurns: { light: 14, full: 30 },
}

function int(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function num(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function modelRef(v: unknown): SubagentModelRef | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.channelId !== 'string' || typeof o.modelId !== 'string' || !o.channelId || !o.modelId) return null
  return { channelId: o.channelId, modelId: o.modelId }
}

/** 完整子代理的并发上限（全力模式 500，否则 16） */
export function fullConcurrencyCap(fullPower: boolean): number {
  return fullPower ? SUBAGENT_HARD_MAX : SUBAGENT_FULL_DEFAULT_CAP
}

/** 合并并校验任意输入（旧文件 / IPC 补丁），保证所有字段都在合法范围 */
export function normalizeSubagentSettings(raw: unknown, base: SubagentSettings = DEFAULT_SUBAGENT_SETTINGS): SubagentSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof SubagentSettings, unknown>>
  const d = base
  const fullPower = typeof r.fullPower === 'boolean' ? r.fullPower : d.fullPower
  const qaRaw = (r.qa && typeof r.qa === 'object' ? r.qa : {}) as Record<string, unknown>
  const wdRaw = (r.watchdog && typeof r.watchdog === 'object' ? r.watchdog : {}) as Record<string, unknown>
  const mtRaw = (r.maxTurns && typeof r.maxTurns === 'object' ? r.maxTurns : {}) as Record<string, unknown>
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    lightConcurrency: int(r.lightConcurrency, 1, SUBAGENT_HARD_MAX, d.lightConcurrency),
    fullConcurrency: int(r.fullConcurrency, 1, fullConcurrencyCap(fullPower), Math.min(d.fullConcurrency, fullConcurrencyCap(fullPower))),
    fullPower,
    fullPowerWarned: typeof r.fullPowerWarned === 'boolean' ? r.fullPowerWarned : d.fullPowerWarned,
    adaptive: typeof r.adaptive === 'boolean' ? r.adaptive : d.adaptive,
    model: 'model' in r ? modelRef(r.model) : d.model,
    qa: {
      enabled: typeof qaRaw.enabled === 'boolean' ? qaRaw.enabled : d.qa.enabled,
      model: 'model' in qaRaw ? modelRef(qaRaw.model) : d.qa.model,
      sampleRate: num(qaRaw.sampleRate, 0, 1, d.qa.sampleRate),
      maxRedo: int(qaRaw.maxRedo, 0, 5, d.qa.maxRedo),
    },
    watchdog: {
      enabled: typeof wdRaw.enabled === 'boolean' ? wdRaw.enabled : d.watchdog.enabled,
      stuckSeconds: int(wdRaw.stuckSeconds, 20, 3600, d.watchdog.stuckSeconds),
      timeoutMinutes: int(wdRaw.timeoutMinutes, 1, 240, d.watchdog.timeoutMinutes),
      perTaskTokenBudget: int(wdRaw.perTaskTokenBudget, 0, 50_000_000, d.watchdog.perTaskTokenBudget),
      burnRatePerMinute: int(wdRaw.burnRatePerMinute, 0, 1_000_000_000, d.watchdog.burnRatePerMinute),
      runTokenBudget: int(wdRaw.runTokenBudget, 0, 10_000_000_000, d.watchdog.runTokenBudget),
    },
    debate: typeof r.debate === 'boolean' ? r.debate : d.debate,
    maxTurns: {
      light: int(mtRaw.light, 2, 100, d.maxTurns.light),
      full: int(mtRaw.full, 2, 200, d.maxTurns.full),
    },
  }
}

/** 应用 IPC 补丁（嵌套对象浅合并后整体校验） */
export function applySettingsPatch(current: SubagentSettings, patch: unknown): SubagentSettings {
  const p = (patch && typeof patch === 'object' ? patch : {}) as Record<string, unknown>
  const merged: Record<string, unknown> = { ...current, ...p }
  for (const k of ['qa', 'watchdog', 'maxTurns'] as const) {
    if (p[k] && typeof p[k] === 'object') merged[k] = { ...(current[k] as object), ...(p[k] as object) }
  }
  // 关闭全力模式时把完整并发收回默认上限
  return normalizeSubagentSettings(merged, current)
}
