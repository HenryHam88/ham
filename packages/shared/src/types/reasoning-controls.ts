/**
 * 思考深度控件（reasoning controls）—— 数据驱动的单一来源。
 *
 * 同一份描述同时服务于：
 * - 渲染进程：输入框「模型 · 深度」按钮与底部面板只展示当前模型真正支持的档位；
 * - Chat 主进程：按 dialect 把所选档位写进最终请求体；
 * - Agent（Pi runtime）：自定义 / 中转渠道由 before_provider_request 扩展用同一序列化器改写请求体。
 *
 * 解析优先级：用户在模型编辑里的手动声明 > 已验证的 reasoning profile（reasoning-profile.ts）
 * > Gemini 官方能力表 > 按模型 ID 自动识别（不论渠道类型，覆盖自定义 / OpenAI 兼容 / 中转 / 自建）。
 */
import type { AgentThinkingLevel } from './agent'
import type { ProviderType } from './channel'
import {
  inferReasoningTransport,
  REASONING_PROFILES,
  resolveReasoningProfile,
  type ReasoningEffortMap,
  type ReasoningProfile,
  type ReasoningTransport,
} from './reasoning-profile'
import { getGeminiModelCapability } from '../utils/gemini-model-capabilities'

/** 全部产品档位（由低到高）。 */
export const THINKING_LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly AgentThinkingLevel[]

/**
 * 请求方言：决定把档位写进请求体的哪个字段。
 * - openai-chat：Chat Completions `reasoning_effort`
 * - openai-responses：Responses `reasoning.effort`
 * - openrouter：`reasoning: { effort }` / `{ enabled: false }`
 * - deepseek：OpenAI 兼容 DeepSeek `thinking: { type }`（+ `reasoning_effort`）
 * - qwen：DashScope / vLLM `enable_thinking` + `thinking_budget`
 * - zai：GLM / Kimi / 豆包 `thinking: { type: enabled | disabled }`（+ `reasoning_effort`）
 * - anthropic-budget：`thinking: { type: 'enabled', budget_tokens }`
 * - anthropic-adaptive：`thinking: { type: 'adaptive' }` + `output_config.effort`
 * - anthropic-deepseek：DeepSeek V4 Anthropic 兼容 `thinking: enabled` + `output_config.effort`
 * - gemini-budget：`generationConfig.thinkingConfig.thinkingBudget`
 * - gemini-level：`generationConfig.thinkingConfig.thinkingLevel`
 * - none：不发送任何思考参数（并清除上游自动添加的思考字段）
 */
export type ReasoningDialect =
  | 'openai-chat'
  | 'openai-responses'
  | 'openrouter'
  | 'deepseek'
  | 'qwen'
  | 'zai'
  | 'anthropic-budget'
  | 'anthropic-adaptive'
  | 'anthropic-deepseek'
  | 'gemini-budget'
  | 'gemini-level'
  | 'none'

export const REASONING_DIALECTS: readonly ReasoningDialect[] = [
  'openai-chat', 'openai-responses', 'openrouter', 'deepseek', 'qwen', 'zai',
  'anthropic-budget', 'anthropic-adaptive', 'anthropic-deepseek', 'gemini-budget', 'gemini-level', 'none',
]

/** 方言的中文说明（模型编辑页下拉框使用）。 */
export const REASONING_DIALECT_LABELS: Record<ReasoningDialect, string> = {
  'openai-chat': 'OpenAI Chat · reasoning_effort',
  'openai-responses': 'OpenAI Responses · reasoning.effort',
  openrouter: 'OpenRouter · reasoning.effort',
  deepseek: 'DeepSeek · thinking.type',
  qwen: 'Qwen · enable_thinking / thinking_budget',
  zai: 'GLM / Kimi / 豆包 · thinking.type',
  'anthropic-budget': 'Anthropic · budget_tokens',
  'anthropic-adaptive': 'Anthropic · adaptive + effort',
  'anthropic-deepseek': 'DeepSeek（Anthropic 兼容）· output_config.effort',
  'gemini-budget': 'Gemini · thinkingBudget',
  'gemini-level': 'Gemini · thinkingLevel',
  none: '不发送思考参数',
}

/** 控件类型。 */
export type ReasoningControlKind = 'none' | 'toggle' | 'effort' | 'budget'

export interface ReasoningBudgetRange {
  min: number
  max: number
}

/** 可跨进程传输（纯数据，无函数）的思考控件描述。 */
export interface ReasoningControls {
  kind: ReasoningControlKind
  /** 面板里展示的档位（由低到高）；包含 off 表示可以关闭思考。 */
  levels: readonly AgentThinkingLevel[]
  /** 没有任何用户选择时的档位。 */
  defaultLevel: AgentThinkingLevel
  /** 模型总是思考（无法关闭）。 */
  alwaysOn: boolean
  dialect: ReasoningDialect
  /** 产品档位 → 线上 effort 值；null 表示该档位不发送 effort。 */
  effortMap?: ReasoningEffortMap
  /** budget 类控件的 token 区间。 */
  budget?: ReasoningBudgetRange
  /** 描述来源，供 UI 展示「手动声明 / 自动识别」并决定 Agent 是否需要改写请求。 */
  source: 'manual' | 'profile' | 'gemini' | 'catalog' | 'model-id'
  /** source=profile 时的 profile id；归一化沿用该 profile 的验证过的规则。 */
  profileId?: ReasoningProfile['id']
}

/** 用户在模型编辑页手动声明的思考控件；auto 表示仅使用自动识别。 */
export interface ModelReasoningDeclaration {
  mode: 'auto' | 'none' | 'toggle' | 'effort' | 'budget'
  /** effort 模式支持的档位（可含 off）。 */
  levels?: AgentThinkingLevel[]
  budgetMin?: number
  budgetMax?: number
  /** 请求方言；不填按模型 ID / 协议推断。 */
  dialect?: ReasoningDialect
  /** 模型总是思考。 */
  alwaysOn?: boolean
  /** 最近一次「检测」结果（仅展示）。 */
  probe?: { at: number; ok: boolean; message: string }
}

// ===== 文案 =====

export const THINKING_LEVEL_LABELS: Record<AgentThinkingLevel, string> = {
  off: '不思考',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
}

export const THINKING_LEVEL_DESCRIPTIONS: Record<AgentThinkingLevel, string> = {
  off: '直接回答，最快、最省 token',
  minimal: '几乎不思考，适合一问一答',
  low: '简单、要快的任务',
  medium: '兼顾速度和深度',
  high: '多步骤、难的问题；更慢，用更多 token',
  xhigh: '复杂难题；更慢，用更多 token',
  max: '最难的问题；最慢，token 用量最多',
}

/** 输入框按钮上的短标签，例如「高」「不思考」「思考」。 */
export function formatThinkingLevelLabel(
  controls: ReasoningControls | undefined,
  level: AgentThinkingLevel | undefined,
): string | undefined {
  if (!controls) return undefined
  if (controls.kind === 'none') return controls.alwaysOn ? '思考' : undefined
  if (!level || level === 'off') return controls.alwaysOn ? '思考' : '不思考'
  if (controls.kind === 'toggle') return '思考'
  return THINKING_LEVEL_LABELS[level]
}

// ===== 模型 ID 归一化 =====

/** 去掉 `vendor/`、`:free`、`[1m]`、`@region` 等中转常见包装，得到可匹配的基础 ID。 */
export function normalizeReasoningModelId(modelId: string | undefined): string {
  if (!modelId) return ''
  let id = modelId.trim().toLowerCase()
  id = id.replace(/\[1m\]$/, '')
  const slash = id.lastIndexOf('/')
  if (slash >= 0) id = id.slice(slash + 1)
  id = id.replace(/:(free|beta|thinking|extended|online|nitro|floor)$/, '')
  id = id.replace(/@[\w.-]+$/, '')
  return id
}

// ===== 档位工具 =====

function levelIndex(level: AgentThinkingLevel): number {
  return THINKING_LEVEL_ORDER.indexOf(level)
}

function sortLevels(levels: Iterable<AgentThinkingLevel>): AgentThinkingLevel[] {
  return [...new Set(levels)].filter((level) => levelIndex(level) >= 0).sort((a, b) => levelIndex(a) - levelIndex(b))
}

function findProfile(id: ReasoningControls['profileId']): ReasoningProfile | undefined {
  return id ? REASONING_PROFILES.find((profile) => profile.id === id) : undefined
}

/**
 * 把任意档位落到当前模型支持的档位上。
 *
 * - 已验证 profile：沿用 profile 自己的归一化规则；
 * - toggle：非 off 即「思考」（high）；
 * - off 不可用（总是思考）：使用默认档位；
 * - 其他：就近向下取（下方没有时再向上）。
 */
export function normalizeThinkingLevelForControls(
  controls: ReasoningControls | undefined,
  level: AgentThinkingLevel | undefined,
): AgentThinkingLevel | undefined {
  if (!controls) return level
  if (controls.kind === 'none') return controls.alwaysOn ? undefined : 'off'
  const requested = level ?? controls.defaultLevel
  const profile = findProfile(controls.profileId)
  if (profile && controls.source === 'profile') {
    const normalized = profile.normalize(requested)
    if (controls.levels.includes(normalized)) return normalized
  }
  if (controls.levels.includes(requested)) return requested
  if (controls.kind === 'toggle') return requested === 'off' ? (controls.alwaysOn ? 'high' : 'off') : 'high'
  if (requested === 'off') return controls.defaultLevel
  const index = levelIndex(requested)
  const candidates: readonly AgentThinkingLevel[] = controls.levels.filter((candidate) => candidate !== 'off')
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = THINKING_LEVEL_ORDER[i]!
    if (candidates.includes(candidate)) return candidate
  }
  for (let i = index + 1; i < THINKING_LEVEL_ORDER.length; i += 1) {
    const candidate = THINKING_LEVEL_ORDER[i]!
    if (candidates.includes(candidate)) return candidate
  }
  return controls.defaultLevel
}

/** 档位对应的思考预算 token（budget 类控件与 Anthropic / Gemini 预算方言）。 */
export function thinkingBudgetForLevel(
  controls: Pick<ReasoningControls, 'budget' | 'levels'>,
  level: AgentThinkingLevel,
): number | undefined {
  if (level === 'off') return undefined
  const range = controls.budget ?? { min: 1024, max: 32768 }
  const min = Math.max(0, Math.round(range.min))
  const max = Math.max(min, Math.round(range.max))
  const ratio: Record<AgentThinkingLevel, number> = {
    off: 0, minimal: 0, low: 0.1, medium: 0.3, high: 0.6, xhigh: 0.8, max: 1,
  }
  const raw = min + (max - min) * ratio[level]
  const rounded = level === 'max' ? max : level === 'minimal' ? min : Math.round(raw / 256) * 256
  return Math.min(max, Math.max(min, rounded))
}

/** 「1.5K」风格的 token 数。 */
export function formatTokenBudget(tokens: number): string {
  if (tokens >= 1000) {
    const k = tokens / 1024
    return `${Number.isInteger(Math.round(k * 10) / 10) ? Math.round(k) : (Math.round(k * 10) / 10)}K`
  }
  return String(tokens)
}

// ===== 构造 =====

const STANDARD_EFFORT_LEVELS = ['off', 'low', 'medium', 'high'] as const satisfies readonly AgentThinkingLevel[]
const BUDGET_LEVELS = ['off', 'low', 'medium', 'high', 'max'] as const satisfies readonly AgentThinkingLevel[]
const TOGGLE_LEVELS = ['off', 'high'] as const satisfies readonly AgentThinkingLevel[]

interface ControlSpec {
  kind: ReasoningControlKind
  dialect: ReasoningDialect
  levels?: readonly AgentThinkingLevel[]
  alwaysOn?: boolean
  defaultLevel?: AgentThinkingLevel
  effortMap?: ReasoningEffortMap
  budget?: ReasoningBudgetRange
}

function buildControls(spec: ControlSpec, source: ReasoningControls['source'], profileId?: ReasoningProfile['id']): ReasoningControls {
  const alwaysOn = spec.alwaysOn ?? false
  let levels: AgentThinkingLevel[]
  switch (spec.kind) {
    case 'none':
      levels = []
      break
    case 'toggle':
      levels = alwaysOn ? ['high'] : [...TOGGLE_LEVELS]
      break
    case 'budget':
      levels = sortLevels(spec.levels ?? BUDGET_LEVELS)
      break
    case 'effort':
      levels = sortLevels(spec.levels ?? STANDARD_EFFORT_LEVELS)
      break
  }
  if (alwaysOn) levels = levels.filter((level) => level !== 'off')
  if ((spec.kind === 'effort' || spec.kind === 'budget') && levels.filter((level) => level !== 'off').length === 0) {
    // 没有可选深度：退化为开关 / 总是思考
    return buildControls({ ...spec, kind: alwaysOn ? 'none' : 'toggle' }, source, profileId)
  }
  const preferred = spec.defaultLevel ?? (levels.includes('high') ? 'high' : levels.includes('medium') ? 'medium' : levels[levels.length - 1])
  const defaultLevel = preferred && levels.includes(preferred) ? preferred : (levels.find((level) => level !== 'off') ?? 'off')
  return {
    kind: spec.kind,
    levels,
    defaultLevel: spec.kind === 'none' ? (alwaysOn ? 'high' : 'off') : defaultLevel,
    alwaysOn,
    dialect: spec.kind === 'none' && !alwaysOn ? 'none' : spec.dialect,
    ...(spec.effortMap ? { effortMap: spec.effortMap } : {}),
    ...(spec.budget ? { budget: spec.budget } : {}),
    source,
    ...(profileId ? { profileId } : {}),
  }
}

function defaultDialectForTransport(transport: ReasoningTransport, kind: ReasoningControlKind): ReasoningDialect {
  switch (transport) {
    case 'openai-responses':
      return 'openai-responses'
    case 'anthropic-messages':
      return kind === 'effort' ? 'anthropic-adaptive' : 'anthropic-budget'
    case 'other':
      return kind === 'effort' ? 'gemini-level' : 'gemini-budget'
    default:
      return 'openai-chat'
  }
}

function profileDialect(profile: ReasoningProfile, transport: ReasoningTransport): ReasoningDialect {
  const encoding = profile.encodings[transport]
  switch (encoding?.kind) {
    case 'adaptive-effort':
      return 'anthropic-adaptive'
    case 'deepseek-output-effort':
      return 'anthropic-deepseek'
    case 'zai-thinking-effort':
      return 'zai'
    default:
      return transport === 'openai-responses' ? 'openai-responses' : 'openai-chat'
  }
}

/** 由 profile 生成控件。 */
export function controlsFromReasoningProfile(profile: ReasoningProfile, transport: ReasoningTransport): ReasoningControls {
  const encoding = profile.encodings[transport]
  const alwaysOn = !profile.levels.includes('off')
  return buildControls({
    kind: 'effort',
    dialect: profileDialect(profile, transport),
    levels: profile.levels,
    alwaysOn,
    defaultLevel: profile.defaultLevel,
    ...(encoding ? { effortMap: encoding.effortMap } : {}),
  }, 'profile', profile.id)
}

// ===== Claude 家族 =====

type ClaudeThinkingMode = 'adaptive' | 'manual' | 'none'

/** 按模型 ID 判断 Claude 的思考协议（与 core/thinking-capability.ts 的判断一致）。 */
export function detectClaudeThinkingMode(modelId: string | undefined): ClaudeThinkingMode {
  const id = normalizeReasoningModelId(modelId)
  if (!id.includes('claude')) return 'none'
  if (/claude-(mythos|fable)/.test(id)) return 'adaptive'
  if (/claude-opus-4[-.]?[6-9]|claude-(opus|sonnet)-[5-9]|claude-[5-9]/.test(id)) return 'adaptive'
  if (/claude-(opus|sonnet|haiku)-4|claude-(sonnet|opus|haiku)-4|claude-3[-.]7|claude-4/.test(id)) return 'manual'
  return 'none'
}

// ===== 按模型 ID 自动识别 =====

/**
 * 不论渠道类型，仅凭模型 ID + 请求协议推断思考控件。
 * 返回 undefined 表示该模型不支持（或无法确认支持）思考控制。
 */
export function detectReasoningControlsFromModelId(
  modelId: string | undefined,
  transport: ReasoningTransport,
): ReasoningControls | undefined {
  const id = normalizeReasoningModelId(modelId)
  if (!id) return undefined
  const spec = detectSpec(id, transport)
  return spec ? buildControls(spec, 'model-id') : undefined
}

const ALWAYS_THINKING: ControlSpec = { kind: 'none', dialect: 'none', alwaysOn: true }

function detectSpec(id: string, transport: ReasoningTransport): ControlSpec | undefined {
  const isAnthropic = transport === 'anthropic-messages'
  const isGoogle = transport === 'other'
  const isResponses = transport === 'openai-responses'
  const effortDialect: ReasoningDialect = isResponses ? 'openai-responses' : 'openai-chat'

  // --- Claude ---
  if (id.includes('claude')) {
    const mode = detectClaudeThinkingMode(id)
    if (mode === 'none') return undefined
    if (isAnthropic) {
      return mode === 'adaptive'
        ? { kind: 'effort', dialect: 'anthropic-adaptive', levels: ['off', 'low', 'medium', 'high', 'max'], defaultLevel: 'high' }
        : { kind: 'budget', dialect: 'anthropic-budget', budget: { min: 1024, max: 32000 }, defaultLevel: 'medium' }
    }
    // OpenAI 兼容中转（new-api / one-api / OpenRouter 等）把 reasoning_effort 翻译为 Claude thinking。
    return { kind: 'effort', dialect: effortDialect, levels: STANDARD_EFFORT_LEVELS, defaultLevel: 'medium' }
  }

  // --- Gemini ---
  if (id.startsWith('gemini')) {
    const capability = getGeminiModelCapability(id)
    if (capability) {
      return isGoogle
        ? { kind: 'effort', dialect: 'gemini-level', levels: capability.thinkingLevels, alwaysOn: true, defaultLevel: capability.defaultThinkingLevel }
        : { kind: 'effort', dialect: effortDialect, levels: capability.thinkingLevels.filter((l) => l !== 'minimal'), alwaysOn: true, defaultLevel: capability.defaultThinkingLevel === 'minimal' ? 'low' : capability.defaultThinkingLevel }
    }
    if (/^gemini-2\.5-pro/.test(id) || /^gemini-3/.test(id)) {
      return isGoogle
        ? { kind: 'budget', dialect: 'gemini-budget', budget: { min: 128, max: 32768 }, alwaysOn: true, defaultLevel: 'high' }
        : { kind: 'effort', dialect: effortDialect, levels: ['low', 'medium', 'high'], alwaysOn: true, defaultLevel: 'high' }
    }
    if (/^gemini-2\.5-flash/.test(id)) {
      const min = id.includes('lite') ? 512 : 1
      return isGoogle
        ? { kind: 'budget', dialect: 'gemini-budget', budget: { min, max: 24576 }, defaultLevel: 'medium' }
        : { kind: 'effort', dialect: effortDialect, levels: STANDARD_EFFORT_LEVELS, effortMap: { off: 'none' }, defaultLevel: 'medium' }
    }
    if (id.includes('thinking')) return ALWAYS_THINKING
    return undefined
  }

  // --- 明确的纯思考模型 ---
  if (/^(qwq|qvq)/.test(id) || /-thinking(?:-|$)/.test(id) || /(^|-)reasoner(?:-|$)/.test(id)
    || /(^|-)r1(?:-|$)/.test(id) || /^glm-z1/.test(id) || /^(hunyuan-t1|ernie-x1|minimax-m[12])/.test(id)) {
    // Doubao / Kimi 的 *-thinking-* 也属于此类
    return ALWAYS_THINKING
  }

  // --- DeepSeek ---
  if (id.startsWith('deepseek')) {
    if (/^deepseek-(v4|flash)/.test(id)) {
      const pro = id.includes('pro')
      const effortMap: ReasoningEffortMap = pro
        ? { minimal: null, low: 'high', medium: null, high: 'high', xhigh: 'max', max: 'max' }
        : { minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'high', max: 'max' }
      return isAnthropic
        ? { kind: 'effort', dialect: 'anthropic-deepseek', levels: ['off', 'low', 'high', 'xhigh', 'max'], effortMap }
        : { kind: 'effort', dialect: 'deepseek', levels: ['off', 'high', 'max'], effortMap: { high: 'high', max: 'max' } }
    }
    if (/^deepseek-(chat|v3\.[1-9])/.test(id)) {
      return isAnthropic
        ? { kind: 'toggle', dialect: 'anthropic-budget', budget: { min: 1024, max: 32000 } }
        : { kind: 'toggle', dialect: 'deepseek' }
    }
    return undefined
  }

  // --- Qwen ---
  if (id.startsWith('qwen')) {
    if (/instruct|coder|-vl-|embedding|-mt-|-tts|-asr|omni/.test(id)) return undefined
    if (/^qwen(3|3\.\d|-plus|-flash|-turbo|-max|-long)/.test(id)) {
      return isAnthropic
        ? { kind: 'budget', dialect: 'anthropic-budget', budget: { min: 1024, max: 38912 }, defaultLevel: 'medium' }
        : { kind: 'budget', dialect: 'qwen', budget: { min: 1024, max: 38912 }, defaultLevel: 'medium' }
    }
    return undefined
  }

  // --- GLM ---
  if (id.startsWith('glm-')) {
    if (/^glm-(4\.[5-9]|[5-9])/.test(id) && !/-(air)?x?-?vision|-voice|-tts/.test(id)) {
      return isAnthropic
        ? { kind: 'toggle', dialect: 'anthropic-budget', budget: { min: 1024, max: 32000 } }
        : { kind: 'toggle', dialect: 'zai' }
    }
    return undefined
  }

  // --- Kimi ---
  if (id.startsWith('kimi') || /^k[2-9](?:[.-]|$)/.test(id)) {
    if (/^(kimi-)?k2[.-][5-9]|^(kimi-)?k[3-9]/.test(id)) {
      return isAnthropic
        ? { kind: 'toggle', dialect: 'anthropic-budget', budget: { min: 1024, max: 32000 } }
        : { kind: 'toggle', dialect: 'zai' }
    }
    return undefined
  }

  // --- 豆包 ---
  if (id.startsWith('doubao')) {
    if (/^doubao-(seed-(1[-.][68]|[2-9])|1[-.]5-ui|seed-code)/.test(id) && !/vision-pro|embedding/.test(id)) {
      return { kind: 'toggle', dialect: isAnthropic ? 'anthropic-budget' : 'zai', ...(isAnthropic ? { budget: { min: 1024, max: 32000 } } : {}) }
    }
    return undefined
  }

  // --- OpenAI ---
  if (/^(gpt-5|o[134])(?:[.-]|$)/.test(id) && !id.endsWith('-chat-latest')) {
    return { kind: 'effort', dialect: effortDialect, levels: ['off', 'low', 'medium', 'high'], effortMap: { off: 'minimal' }, defaultLevel: 'medium' }
  }
  if (/^gpt-oss/.test(id)) {
    return { kind: 'effort', dialect: effortDialect, levels: ['low', 'medium', 'high'], alwaysOn: true, defaultLevel: 'medium' }
  }

  // --- Grok ---
  if (id.startsWith('grok')) {
    if (/^grok-3-mini/.test(id)) {
      return { kind: 'effort', dialect: effortDialect, levels: ['low', 'high'], alwaysOn: true, defaultLevel: 'high' }
    }
    if (/non-reasoning/.test(id)) return undefined
    if (/^grok-(4|code|[5-9])/.test(id)) return ALWAYS_THINKING
    return undefined
  }

  // --- 其他自建 / 开源推理模型的常见命名 ---
  if (/(^|-)(thinking|reasoning)$/.test(id)) return ALWAYS_THINKING
  return undefined
}

// ===== 手动声明 =====

function controlsFromDeclaration(
  declaration: ModelReasoningDeclaration,
  transport: ReasoningTransport,
  detected: ReasoningControls | undefined,
): ReasoningControls {
  const kind: ReasoningControlKind = declaration.mode === 'auto' ? 'none' : declaration.mode
  const alwaysOn = declaration.alwaysOn ?? false
  const inferredDialect = detected && detected.dialect !== 'none' && dialectFitsKind(detected.dialect, kind)
    ? detected.dialect
    : defaultDialectForTransport(transport, kind)
  const dialect = declaration.dialect ?? (kind === 'none' && !alwaysOn ? 'none' : inferredDialect)
  const budgetMin = declaration.budgetMin ?? detected?.budget?.min ?? 1024
  const budgetMax = Math.max(budgetMin, declaration.budgetMax ?? detected?.budget?.max ?? 32768)
  const usesBudget = kind === 'budget' || dialect === 'anthropic-budget' || dialect === 'gemini-budget' || dialect === 'qwen'
  return buildControls({
    kind,
    dialect,
    alwaysOn,
    ...(kind === 'effort' ? { levels: declaration.levels && declaration.levels.length > 0 ? declaration.levels : STANDARD_EFFORT_LEVELS } : {}),
    ...(usesBudget ? { budget: { min: budgetMin, max: budgetMax } } : {}),
    ...(detected?.effortMap && detected.dialect === dialect && kind === 'effort' ? { effortMap: detected.effortMap } : {}),
  }, 'manual')
}

function dialectFitsKind(dialect: ReasoningDialect, kind: ReasoningControlKind): boolean {
  if (kind === 'budget') return dialect === 'qwen' || dialect === 'anthropic-budget' || dialect === 'gemini-budget'
  if (kind === 'effort') return dialect !== 'qwen' && dialect !== 'gemini-budget'
  return true
}

// ===== 统一解析入口 =====

export interface ResolveReasoningControlsInput {
  provider: ProviderType | undefined
  modelId: string | undefined
  declaration?: ModelReasoningDeclaration
  /** 显式协议（Agent 由 Pi API 推出）；缺省按渠道类型推断。 */
  transport?: ReasoningTransport
  /** Pi catalog 声明的档位（仅 Agent）；用于补全 profile 之外的已知模型。 */
  catalogLevels?: readonly AgentThinkingLevel[]
}

/** 这些官方渠道的思考参数与通用协议不兼容，自动识别时一律不发送（手动声明除外）。 */
const PROVIDERS_WITHOUT_THINKING_PARAMS: ReadonlySet<ProviderType> = new Set([
  'kimi-coding', 'zhipu-coding', 'zhipu-coding-team', 'minimax', 'qwen-token-plan', 'xiaomi-token-plan',
])

/** 判断渠道是否为「自定义 / 兼容 / 中转」类：这些渠道的模型能力只能靠模型 ID 判断。 */
export function isGenericReasoningProvider(provider: ProviderType | undefined): boolean {
  return provider === 'custom' || provider === 'openai' || provider === 'anthropic-compatible' || provider === 'openai-responses' || provider === undefined
}

export function resolveReasoningControls(input: ResolveReasoningControlsInput): ReasoningControls | undefined {
  const transport = input.transport ?? inferReasoningTransport(input.provider)
  const detected = detectReasoningControlsFromModelId(input.modelId, transport)
  const declaration = input.declaration
  if (declaration && declaration.mode !== 'auto') {
    return controlsFromDeclaration(declaration, transport, detected)
  }
  if (input.provider && PROVIDERS_WITHOUT_THINKING_PARAMS.has(input.provider)) {
    return input.catalogLevels && input.catalogLevels.length > 0
      ? buildControls({ kind: 'effort', dialect: 'none', levels: input.catalogLevels }, 'catalog')
      : undefined
  }

  const profile = resolveReasoningProfile({ modelId: input.modelId, transport })
    ?? resolveReasoningProfile({ modelId: normalizeReasoningModelId(input.modelId), transport })
  if (profile) return controlsFromReasoningProfile(profile, transport)

  if (transport === 'other') {
    const gemini = getGeminiModelCapability(normalizeReasoningModelId(input.modelId))
    if (gemini) {
      return buildControls({ kind: 'effort', dialect: 'gemini-level', levels: gemini.thinkingLevels, alwaysOn: true, defaultLevel: gemini.defaultThinkingLevel }, 'gemini')
    }
  }

  // 通用 / 中转渠道：模型 ID 识别出专有方言时优先于 catalog（catalog 只知道官方渠道的编码）。
  if (detected && isGenericReasoningProvider(input.provider)) return detected
  if (input.catalogLevels && input.catalogLevels.length > 0) {
    const levels = sortLevels(input.catalogLevels)
    const alwaysOn = !levels.includes('off')
    return buildControls({
      kind: levels.filter((level) => level !== 'off').length > 1 ? 'effort' : 'toggle',
      dialect: detected?.dialect ?? defaultDialectForTransport(transport, 'effort'),
      levels,
      alwaysOn,
    }, 'catalog')
  }
  return detected
}

/** Agent 是否需要由 Proma 扩展改写请求体（Pi 自身不认识的方言 / 手动声明）。 */
export function controlsRequireRequestRewrite(controls: ReasoningControls | undefined): boolean {
  return controls?.source === 'manual' || controls?.source === 'model-id'
}

/** 选择档位后的有效状态（UI 与日志）。 */
export function isThinkingActive(controls: ReasoningControls | undefined, level: AgentThinkingLevel | undefined): boolean {
  if (!controls) return false
  if (controls.alwaysOn) return true
  if (controls.kind === 'none') return false
  return Boolean(level && level !== 'off')
}
