/**
 * 思考深度控制（数据驱动，参考 Cherry Studio 的 reasoning 能力表）
 *
 * 一处回答三个问题，Agent 与 Chat 共用：
 * 1. 这个模型能怎么控制思考？（无 / 总是思考 / 仅开关 / 档位 / Token 预算）
 * 2. 界面应该展示哪些档位、默认哪一档？
 * 3. 选中的档位最终写进请求体的哪些字段？（applyThinkingToBody）
 *
 * 优先级：模型编辑页的自定义声明 > 已验证的 reasoning profile（DeepSeek V4 / OpenAI / Kimi K3 / GLM 5.x）
 *        > 内置规则表（Claude / Gemini / Qwen / 豆包 / 智谱 / Grok / 「总是思考」模型）> 不支持。
 *
 * 档位不被当前模型支持时：用户显式选择 → 向下取最近的档位（没有更低的就取最低档）；
 * 继承的默认值 → 「关闭」在不能关闭的模型上回到模型默认档，其余同样向下取最近档。
 */
import type { AgentThinkingLevel } from '../types/agent'
import type { ProviderType } from '../types/channel'
import {
  inferReasoningTransport,
  resolveReasoningProfile,
  type ReasoningCapability,
  type ReasoningEffortMap,
  type ReasoningTransport,
} from '../types/reasoning-profile'
import { getGeminiModelCapability } from './gemini-model-capabilities'

// ===== 档位元数据 =====

/** 从低到高的全部产品档位 */
export const THINKING_LEVEL_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly AgentThinkingLevel[]

export const THINKING_LEVEL_LABELS: Readonly<Record<AgentThinkingLevel, string>> = {
  off: '关闭',
  minimal: '最小',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
}

/** 每档一句话说明（Codex 风格） */
export const THINKING_LEVEL_DESCRIPTIONS: Readonly<Record<AgentThinkingLevel, string>> = {
  off: '不思考，直接回答，最快',
  minimal: '几乎不思考，适合一句话能答的问题',
  low: '简单、要快的任务',
  medium: '兼顾速度和深度',
  high: '多步骤、较难的问题',
  xhigh: '复杂推理和难题，耗时更长',
  max: '最大思考深度，最慢、最耗额度',
}

export function isThinkingLevel(value: unknown): value is AgentThinkingLevel {
  return typeof value === 'string' && (THINKING_LEVEL_ORDER as readonly string[]).includes(value)
}

// ===== 类型 =====

/** 选中档位写入请求体的方式 */
export type ThinkingEncoding =
  /** 不写任何思考字段 */
  | 'none'
  /** Pi runtime 自己编码（Agent，模型在 Pi catalog 中有 reasoning 能力） */
  | 'pi'
  /** OpenAI Chat Completions：`reasoning_effort` */
  | 'openai-reasoning-effort'
  /** OpenAI Responses：`reasoning: { effort, summary }` */
  | 'openai-responses-effort'
  /** Anthropic adaptive：`thinking: { type: 'adaptive' }` + `output_config.effort` */
  | 'anthropic-adaptive'
  /** Anthropic 旧版：`thinking: { type: 'enabled', budget_tokens }` */
  | 'anthropic-budget'
  /** DeepSeek V4（Anthropic 兼容）：`thinking: enabled|disabled` + `output_config.effort` */
  | 'deepseek-effort'
  /** Gemini 3：`thinkingConfig.thinkingLevel` */
  | 'gemini-level'
  /** Gemini 2.5：`thinkingConfig.thinkingBudget` */
  | 'gemini-budget'
  /** 通义千问 DashScope：`enable_thinking` + `thinking_budget` */
  | 'qwen-thinking'
  /** 豆包（火山方舟）：`thinking: { type }` + `reasoning_effort` */
  | 'doubao-thinking'
  /** 智谱：`thinking: { type }`（GLM 5.x 另带 `reasoning_effort`） */
  | 'zai-thinking'
  /** 其它 OpenAI 兼容网关（自定义声明）：`enable_thinking` + `thinking_budget` */
  | 'generic-thinking'

export type ThinkingControlKind =
  /** 不支持思考：不显示任何思考控件 */
  | 'none'
  /** 总是思考且不可调：按钮常亮并提示「此模型总是思考」 */
  | 'always'
  /** 仅开关 */
  | 'toggle'
  /** 档位 */
  | 'levels'
  /** Token 预算（滑杆） */
  | 'budget'

export interface ThinkingBudgetRange {
  min: number
  max: number
  step: number
  defaultTokens: number
}

export interface ThinkingControl {
  kind: ThinkingControlKind
  /** 可选档位（从低到高）。toggle = ['off', 'high']；budget = ['off'?, 'high']；none/always = [] */
  levels: readonly AgentThinkingLevel[]
  /** 模型默认档位 */
  defaultLevel: AgentThinkingLevel
  /** 能否关闭思考 */
  canDisable: boolean
  encoding: ThinkingEncoding
  /** 档位 → 协议 effort 值（缺省为档位名本身；null 表示该档不可用） */
  effortMap?: ReasoningEffortMap
  /** 档位 → 思考 Token 预算（budget 类编码） */
  budgetMap?: Partial<Record<AgentThinkingLevel, number>>
  /** kind === 'budget' 时的滑杆范围 */
  budget?: ThinkingBudgetRange
  /** 能力来源，便于排查 */
  source: 'custom' | 'profile' | 'pi-catalog' | 'builtin'
}

/** 会话里保存的选择 */
export interface ThinkingSelection {
  level: AgentThinkingLevel
  /** kind === 'budget' 时的 Token 数 */
  budgetTokens?: number
}

/** 模型编辑页的自定义思考声明（存于 ChannelModel.thinking） */
export interface ModelThinkingConfig {
  /** auto = 自动识别（默认）；其余为用户手动声明 */
  mode: 'auto' | 'none' | 'always' | 'toggle' | 'levels' | 'budget'
  /** mode === 'levels' 时可用的档位 */
  levels?: AgentThinkingLevel[]
  /** mode === 'budget' 时的预算上限（Token） */
  budgetMax?: number
  /** 该模型新会话的默认档位（任何模式都可设） */
  defaultLevel?: AgentThinkingLevel
  /** mode === 'budget' 时新会话的默认预算 */
  defaultBudget?: number
  /**
   * 手动指定请求方言（编辑页「请求格式」）。缺省 = 按渠道协议 + 模型家族自动推断。
   * 'pi' / 'none' 不可手动选择，会被忽略。mode === 'auto' 时也生效（只换编码，档位仍按自动识别）。
   */
  encoding?: ThinkingEncoding
}

/** 编辑页可手动选择的请求方言（不含 'none' / 'pi'） */
export const MANUAL_THINKING_ENCODINGS: readonly ThinkingEncoding[] = [
  'openai-reasoning-effort', 'openai-responses-effort', 'anthropic-adaptive', 'anthropic-budget', 'deepseek-effort',
  'gemini-level', 'gemini-budget', 'qwen-thinking', 'doubao-thinking', 'zai-thinking', 'generic-thinking',
]

/** 取出合法的手动编码；'pi' / 'none' / 未知值返回 undefined */
export function manualThinkingEncoding(config: ModelThinkingConfig | undefined): ThinkingEncoding | undefined {
  const value = config?.encoding
  return value && MANUAL_THINKING_ENCODINGS.includes(value) ? value : undefined
}

export const NO_THINKING_CONTROL: ThinkingControl = Object.freeze({
  kind: 'none',
  levels: [],
  defaultLevel: 'off',
  canDisable: true,
  encoding: 'none',
  source: 'builtin',
}) as ThinkingControl

// ===== 预算表 =====

const DEFAULT_BUDGET_MAP: Readonly<Partial<Record<AgentThinkingLevel, number>>> = {
  minimal: 1024,
  low: 4096,
  medium: 8192,
  high: 16384,
  xhigh: 24576,
  max: 32000,
}

export const THINKING_BUDGET_MIN = 1024
export const THINKING_BUDGET_STEP = 1024
export const THINKING_BUDGET_DEFAULT_MAX = 32768

function clampBudgetMap(max: number, levels: readonly AgentThinkingLevel[]): Partial<Record<AgentThinkingLevel, number>> {
  const map: Partial<Record<AgentThinkingLevel, number>> = {}
  for (const level of levels) {
    if (level === 'off') continue
    map[level] = Math.min(DEFAULT_BUDGET_MAP[level] ?? 16384, max)
  }
  if (levels.includes('max')) map.max = max
  return map
}

// ===== 工具函数 =====

function rank(level: AgentThinkingLevel): number {
  return THINKING_LEVEL_ORDER.indexOf(level)
}

function sortLevels(levels: Iterable<AgentThinkingLevel>): AgentThinkingLevel[] {
  return [...new Set(levels)].filter(isThinkingLevel).sort((a, b) => rank(a) - rank(b))
}

/** 是否需要在界面上提供选择（none / always 不需要） */
export function isThinkingAdjustable(control: ThinkingControl): boolean {
  return control.kind === 'toggle' || control.kind === 'levels' || control.kind === 'budget'
}

/** 当前选择是否处于「思考中」 */
export function isThinkingActive(control: ThinkingControl, level: AgentThinkingLevel | undefined): boolean {
  if (control.kind === 'none') return false
  if (control.kind === 'always') return true
  return level !== 'off'
}

/**
 * 显式选择的档位在当前模型不可用时：向下取最近的可用档；没有更低的则取最低档。
 */
export function stepDownThinkingLevel(
  levels: readonly AgentThinkingLevel[],
  requested: AgentThinkingLevel,
): AgentThinkingLevel | undefined {
  if (levels.length === 0) return undefined
  if (levels.includes(requested)) return requested
  const sorted = sortLevels(levels)
  const requestedRank = rank(requested)
  let best: AgentThinkingLevel | undefined
  for (const level of sorted) {
    if (rank(level) <= requestedRank) best = level
  }
  return best ?? sorted[0]
}

/**
 * 把一个档位归一化到当前模型可用的档位。
 * - none / always：返回 undefined（不写思考字段）
 * - explicit=false（继承的默认值）且请求「关闭」但模型不能关闭：回到模型默认档
 */
export function normalizeThinkingLevel(
  control: ThinkingControl,
  requested: AgentThinkingLevel | undefined,
  options: { explicit?: boolean } = {},
): AgentThinkingLevel | undefined {
  if (!isThinkingAdjustable(control)) return undefined
  const level = requested ?? control.defaultLevel
  if (control.levels.includes(level)) return level
  if (control.kind === 'toggle' || control.kind === 'budget') {
    // 开关类：任何「开」的档位都映射为 high，关闭映射为 off（不能关闭时为 high）
    if (level === 'off') return control.canDisable ? 'off' : 'high'
    return 'high'
  }
  if (level === 'off' && !control.canDisable && !options.explicit) return control.defaultLevel
  return stepDownThinkingLevel(control.levels, level)
}

/** 切换模型时：显式档位不受支持则向下取最近档，返回提示文案 */
export function stepDownOnModelSwitch(
  control: ThinkingControl,
  level: AgentThinkingLevel | undefined,
  modelName: string,
): { level: AgentThinkingLevel; notice: string } | undefined {
  if (!level || !isThinkingAdjustable(control)) return undefined
  const next = normalizeThinkingLevel(control, level, { explicit: true })
  if (!next || next === level) return undefined
  const from = THINKING_LEVEL_LABELS[level]
  const to = THINKING_LEVEL_LABELS[next]
  if (control.kind === 'toggle' || control.kind === 'budget') {
    // 开关类模型上「高 / 极高」等都等价于「开」，不必提示
    if (level !== 'off' && next !== 'off') return { level: next, notice: '' }
  }
  return {
    level: next,
    notice: level === 'off'
      ? `${modelName} 不能关闭思考，已切换为「${to}」`
      : `${modelName} 不支持「${from}」，已切换为「${to}」`,
  }
}

/** 预算归一化到范围内并对齐步长 */
export function normalizeThinkingBudget(control: ThinkingControl, tokens: number | undefined): number | undefined {
  if (control.kind !== 'budget' || !control.budget) return undefined
  const { min, max, step, defaultTokens } = control.budget
  const value = typeof tokens === 'number' && Number.isFinite(tokens) ? tokens : defaultTokens
  const clamped = Math.min(max, Math.max(min, value))
  return Math.round(clamped / step) * step || min
}

/** 档位按钮旁的短标签：「高」「8K」「总是思考」，none 返回 undefined */
export function formatThinkingShortLabel(control: ThinkingControl, selection: ThinkingSelection | undefined): string | undefined {
  if (control.kind === 'none') return undefined
  if (control.kind === 'always') return '总是思考'
  const level = normalizeThinkingLevel(control, selection?.level)
  if (!level) return undefined
  if (level === 'off') return '不思考'
  if (control.kind === 'toggle') return '思考'
  if (control.kind === 'budget') {
    const tokens = normalizeThinkingBudget(control, selection?.budgetTokens)
    return tokens ? formatTokens(tokens) : '思考'
  }
  return THINKING_LEVEL_LABELS[level]
}

export function formatTokens(tokens: number): string {
  if (tokens >= 1000) {
    const k = tokens / 1024
    return `${Number.isInteger(k) ? k : k.toFixed(1)}K`
  }
  return String(tokens)
}

// ===== 能力识别 =====

export interface ResolveThinkingControlInput {
  provider: ProviderType | undefined
  modelId: string | undefined
  /** 模型编辑页的自定义声明 */
  config?: ModelThinkingConfig
  /**
   * Agent：Pi catalog / profile 给出的能力。存在时由 Pi 编码请求（encoding = 'pi'），
   * 自定义声明仍然优先。
   */
  piCapability?: ReasoningCapability
}

function levelsControl(
  levels: readonly AgentThinkingLevel[],
  defaultLevel: AgentThinkingLevel,
  encoding: ThinkingEncoding,
  source: ThinkingControl['source'],
  extra: Partial<ThinkingControl> = {},
): ThinkingControl {
  const sorted = sortLevels(levels)
  const canDisable = sorted.includes('off')
  const onLevels = sorted.filter((l) => l !== 'off')
  if (onLevels.length === 0) return { ...NO_THINKING_CONTROL, source }
  const fallbackDefault = onLevels.includes('high') ? 'high' : onLevels[onLevels.length - 1]!
  return {
    kind: 'levels',
    levels: sorted,
    defaultLevel: sorted.includes(defaultLevel) ? defaultLevel : fallbackDefault,
    canDisable,
    encoding,
    source,
    ...extra,
  }
}

function toggleControl(encoding: ThinkingEncoding, source: ThinkingControl['source'], extra: Partial<ThinkingControl> = {}): ThinkingControl {
  return {
    kind: 'toggle',
    levels: ['off', 'high'],
    defaultLevel: 'high',
    canDisable: true,
    encoding,
    source,
    ...extra,
  }
}

function alwaysControl(source: ThinkingControl['source']): ThinkingControl {
  return { kind: 'always', levels: [], defaultLevel: 'high', canDisable: false, encoding: 'none', source }
}

function lower(modelId: string | undefined): string {
  return (modelId ?? '').trim().toLowerCase().replace(/^models\//, '')
}

/** 去掉网关前缀（如 `anthropic/claude-...`、`deepseek-ai/DeepSeek-R1`） */
function baseModelId(id: string): string {
  const slash = id.lastIndexOf('/')
  return slash >= 0 ? id.slice(slash + 1) : id
}

const ANTHROPIC_PROTOCOL_PROVIDERS: ReadonlySet<ProviderType> = new Set<ProviderType>([
  'anthropic', 'anthropic-compatible', 'deepseek', 'kimi-api', 'kimi-coding', 'zhipu-coding', 'zhipu-coding-team',
  'minimax', 'qwen-anthropic', 'qwen-token-plan', 'xiaomi', 'xiaomi-token-plan',
])

/** 这些 Anthropic 协议渠道不接受 thinking 字段（与 detectThinkingCapability 的 omit 策略一致） */
const ANTHROPIC_THINKING_OMIT_PROVIDERS: ReadonlySet<ProviderType> = new Set<ProviderType>([
  'kimi-api', 'kimi-coding', 'zhipu-coding', 'zhipu-coding-team', 'minimax', 'qwen-token-plan', 'xiaomi-token-plan',
])

/** 名称上明确「总是思考」的模型（任何渠道） */
function isAlwaysThinkingModel(id: string): boolean {
  const base = baseModelId(id)
  return /(^|[-_.])(thinking|reasoner|reasoning)([-_.]|$)/.test(base)
    || /^deepseek-r1/.test(base)
    || /^qwq/.test(base)
    || /^qvq/.test(base)
    || /^glm-z1/.test(base)
    || /^kimi-k2-thinking/.test(base)
    || (/^grok-4/.test(base) && !/non-reasoning/.test(base))
    || /^magistral/.test(base)
}

function claudeControl(id: string, provider: ProviderType): ThinkingControl | undefined {
  const base = baseModelId(id)
  if (!base.startsWith('claude-')) return undefined
  const effortMap: ReasoningEffortMap = { low: 'low', medium: 'medium', high: 'high', max: 'max' }
  if (/^claude-mythos-preview/.test(base)) {
    // 只支持 adaptive，且不接受 disabled
    return levelsControl(['low', 'medium', 'high', 'max'], 'high', 'anthropic-adaptive', 'builtin', { effortMap })
  }
  if (/^claude-(opus-4-[6-9]|opus-[5-9]|sonnet-[5-9]|haiku-[5-9]|fable-5)/.test(base)) {
    return levelsControl(['off', 'low', 'medium', 'high', 'max'], 'high', 'anthropic-adaptive', 'builtin', { effortMap })
  }
  // 旧版 extended thinking（3.7 / 4.x）：budget_tokens 必须 < max_tokens
  if (/^claude-(3-7|3\.7)|^claude-(opus|sonnet|haiku)-4/.test(base) || /^claude-[a-z]+-4/.test(base)) {
    const opus4 = /^claude-opus-4(-1)?(?:-\d{8}|$|-latest)/.test(base)
    const levels: AgentThinkingLevel[] = opus4 ? ['off', 'low', 'medium', 'high'] : ['off', 'low', 'medium', 'high', 'max']
    return levelsControl(levels, 'high', 'anthropic-budget', 'builtin', { budgetMap: clampBudgetMap(opus4 ? 16384 : 32000, levels) })
  }
  void provider
  return undefined
}

function geminiControl(id: string): ThinkingControl | undefined {
  const base = baseModelId(id)
  if (!base.startsWith('gemini-')) return undefined
  const capability = getGeminiModelCapability(base)
  if (capability) {
    // Gemini 3 无法关闭思考，只能调深度
    return levelsControl(capability.thinkingLevels, capability.defaultThinkingLevel, 'gemini-level', 'builtin')
  }
  if (/^gemini-2\.5-pro/.test(base)) {
    const levels: AgentThinkingLevel[] = ['low', 'medium', 'high', 'max']
    return levelsControl(levels, 'high', 'gemini-budget', 'builtin', { budgetMap: clampBudgetMap(32768, levels) })
  }
  if (/^gemini-2\.5-flash/.test(base)) {
    const levels: AgentThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']
    return levelsControl(levels, 'high', 'gemini-budget', 'builtin', { budgetMap: clampBudgetMap(24576, levels) })
  }
  if (/^gemini-(3|[4-9])/.test(base)) {
    // 未收录的新 Gemini：保留旧行为（开关 + 16K 预算），交给服务端兜底
    return toggleControl('gemini-budget', 'builtin', { budgetMap: { high: 16384 } })
  }
  return undefined
}

/** 通义混合思考模型（可开关思考）：qwen3-*、qwen3.x、qwen-plus/turbo/flash；不含 instruct / coder / vl / thinking 专用版 */
function isQwenHybrid(base: string): boolean {
  if (!/^(qwen|qwq|qvq)/.test(base)) return false
  if (/instruct|thinking/.test(base)) return false
  return /^qwen3(?!-coder)(?!.*-vl-)/.test(base) || /^qwen-(plus|turbo|flash)(?!-character)/.test(base) || /^qwen3\.\d/.test(base)
}

function qwenControl(id: string, provider: ProviderType): ThinkingControl | undefined {
  const base = baseModelId(id)
  if (!isQwenHybrid(base)) return undefined
  if (provider === 'qwen') {
    const levels: AgentThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']
    return levelsControl(levels, 'high', 'qwen-thinking', 'builtin', { budgetMap: clampBudgetMap(38912, levels) })
  }
  if (provider === 'qwen-anthropic') {
    const levels: AgentThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']
    return levelsControl(levels, 'high', 'anthropic-budget', 'builtin', { budgetMap: clampBudgetMap(32768, levels) })
  }
  return undefined
}

function doubaoControl(id: string): ThinkingControl | undefined {
  const base = baseModelId(id)
  if (/^doubao-seed-(1[-.][68]|2|code)|^doubao-seed-1-6/.test(base) && !/thinking|flash-?vision/.test(base)) {
    return levelsControl(['off', 'minimal', 'low', 'medium', 'high'], 'medium', 'doubao-thinking', 'builtin')
  }
  if (/^deepseek-v3[-.]1|^deepseek-v3[-.]2|^kimi-k2/.test(base) && !/thinking/.test(base)) {
    return toggleControl('doubao-thinking', 'builtin')
  }
  return undefined
}

function zhipuControl(id: string): ThinkingControl | undefined {
  const base = baseModelId(id)
  if (/^glm-(4\.5|4\.6|4\.7|5(\.[01])?)(?![\d.])/.test(base)) return toggleControl('zai-thinking', 'builtin')
  return undefined
}

function profileControl(provider: ProviderType | undefined, id: string, transport: ReasoningTransport): ThinkingControl | undefined {
  const profile = resolveReasoningProfile({ modelId: id, transport }) ?? resolveReasoningProfile({ modelId: baseModelId(id), transport })
  const encoding = profile?.encodings[transport]
  if (!profile || !encoding) return undefined
  let wire: ThinkingEncoding
  switch (encoding.kind) {
    case 'deepseek-output-effort': wire = 'deepseek-effort'; break
    case 'adaptive-effort': wire = 'anthropic-adaptive'; break
    case 'openai-reasoning-effort': wire = transport === 'openai-responses' ? 'openai-responses-effort' : 'openai-reasoning-effort'; break
    case 'zai-thinking-effort': wire = 'zai-thinking'; break
  }
  // 豆包渠道上的 GLM 5.x 走火山方舟协议
  if (provider === 'doubao-api' && wire === 'zai-thinking') wire = 'doubao-thinking'
  return levelsControl(profile.levels, profile.defaultLevel, wire, 'profile', { effortMap: encoding.effortMap })
}

const RELAY_EFFORT_MAP: ReasoningEffortMap = { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' }

/** 把可调控件改成 Anthropic budget 编码（Anthropic 协议的中转/自建网关上跑非 Claude 模型时） */
function asAnthropicBudget(control: ThinkingControl, maxBudget: number): ThinkingControl {
  if (control.kind === 'toggle') return toggleControl('anthropic-budget', control.source, { budgetMap: { high: Math.min(16384, maxBudget) } })
  return levelsControl(control.levels, control.defaultLevel, 'anthropic-budget', control.source, { budgetMap: clampBudgetMap(maxBudget, control.levels) })
}

/**
 * 按模型家族识别（不依赖渠道类型）：用于 custom / OpenAI 兼容 / Anthropic 兼容 / 中转 / 自建网关。
 * 请求方言由模型家族 + 渠道协议共同决定：
 * - OpenAI 兼容：qwen → enable_thinking + thinking_budget；glm / kimi-k2.5 / deepseek-v3.x → thinking.type；
 *   豆包 seed → thinking.type + reasoning_effort；gpt/o/grok-mini/gpt-oss/claude/gemini（中转）→ reasoning_effort
 * - Anthropic 兼容：claude 按原生规则；其他混合思考模型 → thinking.budget_tokens
 * - OpenAI Responses：只给 effort 类（reasoning.effort）
 * gpt-5* / o* / deepseek-v4 / glm-5.2+ / kimi-k3 已由 reasoning profile 覆盖。
 */
export function detectFamilyThinkingControl(modelId: string | undefined, transport: ReasoningTransport): ThinkingControl | undefined {
  const id = lower(modelId)
  if (!id) return undefined
  const base = baseModelId(id)
  const anthropic = transport === 'anthropic-messages'
  const responses = transport === 'openai-responses'
  const effortEncoding: ThinkingEncoding = responses ? 'openai-responses-effort' : 'openai-reasoning-effort'

  // Claude：Anthropic 协议按原生规则；OpenAI 协议的中转（OpenRouter / new-api / one-api）用 reasoning_effort
  if (base.startsWith('claude-')) {
    const native = claudeControl(id, 'anthropic-compatible')
    if (!native || anthropic) return native
    const levels = native.levels.filter((l) => l === 'off' || l === 'low' || l === 'medium' || l === 'high')
    return levelsControl(levels, 'high', effortEncoding, 'builtin', responses ? { effortMap: { off: 'none' } } : {})
  }

  // Gemini（OpenAI 兼容端点接受 reasoning_effort；2.5 Flash 可用 none 关闭）
  if (base.startsWith('gemini-')) {
    const capability = getGeminiModelCapability(base)
    let control: ThinkingControl | undefined
    if (capability) control = levelsControl(capability.thinkingLevels, capability.defaultThinkingLevel, effortEncoding, 'builtin')
    else if (/^gemini-2\.5-pro/.test(base)) control = levelsControl(['low', 'medium', 'high'], 'high', effortEncoding, 'builtin')
    else if (/^gemini-2\.5-flash/.test(base)) control = levelsControl(['off', 'low', 'medium', 'high'], 'medium', effortEncoding, 'builtin', { effortMap: { off: 'none' } })
    if (!control) return undefined
    return anthropic ? asAnthropicBudget(control, 24576) : control
  }

  // DeepSeek V4（profile 只验证了 Anthropic 协议）：OpenAI 兼容端点用 thinking.type + reasoning_effort
  if (/^deepseek-(v4-)?(pro|flash)(-|$)/.test(base) && !anthropic) {
    const profile = resolveReasoningProfile({ modelId: base, transport: 'anthropic-messages' })
    const encoding = profile?.encodings['anthropic-messages']
    if (profile && encoding && !responses) {
      return levelsControl(profile.levels, profile.defaultLevel, 'zai-thinking', 'builtin', { effortMap: encoding.effortMap })
    }
    if (profile && responses) return levelsControl(profile.levels, profile.defaultLevel, effortEncoding, 'builtin', { effortMap: RELAY_EFFORT_MAP })
  }

  if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
  // MiniMax M1 / M2 系列：交错思考，不能关闭
  if (/^minimax-m\d/.test(base) || /^abab/.test(base) && /reason/.test(base)) return alwaysControl('builtin')

  // 通义 qwen3 混合思考
  if (isQwenHybrid(base)) {
    const levels: AgentThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']
    if (anthropic) return levelsControl(levels, 'high', 'anthropic-budget', 'builtin', { budgetMap: clampBudgetMap(32768, levels) })
    if (responses) return undefined
    return levelsControl(levels, 'high', 'qwen-thinking', 'builtin', { budgetMap: clampBudgetMap(38912, levels) })
  }

  // 智谱 GLM 4.5 – 5.x（5.2 / 5.3 由 profile 覆盖）、Kimi K2.5+、DeepSeek V3.1 / V3.2：thinking.type 开关
  if (/^glm-(4\.5|4\.6|4\.7|5(\.\d)?)(?![\d.])/.test(base) && !/^glm-4\.\dv/.test(base)
    || /^kimi-k2\.[5-9]/.test(base)
    || /^deepseek-v3[-.][12](?!\d)/.test(base)) {
    if (anthropic) return toggleControl('anthropic-budget', 'builtin', { budgetMap: { high: 16384 } })
    if (responses) return undefined
    return toggleControl('zai-thinking', 'builtin')
  }

  // 豆包 seed：thinking.type + reasoning_effort
  if (/^doubao-seed/.test(base)) {
    const control = doubaoControl(id)
    if (!control) return undefined
    if (anthropic) return asAnthropicBudget(control, 32768)
    return responses ? undefined : control
  }

  // grok-3-mini：low / high
  if (/^grok-3-mini/.test(base)) {
    return anthropic ? undefined : levelsControl(['low', 'high'], 'high', effortEncoding, 'builtin')
  }
  // gpt-oss：low / medium / high，不能关闭
  if (/^gpt-oss/.test(base)) {
    return anthropic ? undefined : levelsControl(['low', 'medium', 'high'], 'medium', effortEncoding, 'builtin', { effortMap: RELAY_EFFORT_MAP })
  }
  // 网关前缀下的 gpt-5 / o 系列（profile 未匹配时兜底）
  if (/^gpt-5/.test(base) && !/chat-latest/.test(base) || /^(o1|o3|o4)(-|$)/.test(base)) {
    if (anthropic) return undefined
    const canDisable = /^gpt-5\.[1-9]/.test(base)
    const levels: AgentThinkingLevel[] = canDisable ? ['off', 'low', 'medium', 'high'] : /^gpt-5/.test(base) ? ['minimal', 'low', 'medium', 'high'] : ['low', 'medium', 'high']
    return levelsControl(levels, 'medium', effortEncoding, 'builtin', { effortMap: { off: 'none' } })
  }
  return undefined
}

/** 订阅登录渠道只认已验证的 profile / 总是思考，不按家族猜方言 */
const NO_FAMILY_FALLBACK_PROVIDERS: ReadonlySet<ProviderType> = new Set<ProviderType>(['openai-codex', 'github-copilot', 'google'])

/** 内置规则（不含自定义声明与 Pi capability） */
export function detectBuiltinThinkingControl(provider: ProviderType | undefined, modelId: string | undefined): ThinkingControl {
  const control = detectProviderThinkingControl(provider, modelId)
  if (control.kind !== 'none' || !provider || !modelId) return control
  if (NO_FAMILY_FALLBACK_PROVIDERS.has(provider) || ANTHROPIC_THINKING_OMIT_PROVIDERS.has(provider)) return control
  return detectFamilyThinkingControl(modelId, inferReasoningTransport(provider)) ?? control
}

function detectProviderThinkingControl(provider: ProviderType | undefined, modelId: string | undefined): ThinkingControl {
  const id = lower(modelId)
  if (!id || !provider) return NO_THINKING_CONTROL
  const transport = inferReasoningTransport(provider)

  const fromProfile = profileControl(provider, id, transport)
  if (fromProfile) return fromProfile

  if (provider === 'google') return geminiControl(id) ?? NO_THINKING_CONTROL

  if (ANTHROPIC_PROTOCOL_PROVIDERS.has(provider)) {
    if (ANTHROPIC_THINKING_OMIT_PROVIDERS.has(provider)) {
      return isAlwaysThinkingModel(id) ? alwaysControl('builtin') : NO_THINKING_CONTROL
    }
    const claude = claudeControl(id, provider)
    if (claude) return claude
    if (provider === 'deepseek') {
      if (/reasoner|r1/.test(id)) return alwaysControl('builtin')
      return toggleControl('anthropic-budget', 'builtin', { budgetMap: { high: 16384 } })
    }
    const qwen = qwenControl(id, provider)
    if (qwen) return qwen
    if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
    if (provider === 'xiaomi' && /^mimo/.test(baseModelId(id))) {
      return toggleControl('anthropic-budget', 'builtin', { budgetMap: { high: 16384 } })
    }
    return NO_THINKING_CONTROL
  }

  if (provider === 'qwen') {
    if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
    return qwenControl(id, provider) ?? NO_THINKING_CONTROL
  }
  if (provider === 'doubao-api') {
    if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
    return doubaoControl(id) ?? NO_THINKING_CONTROL
  }
  if (provider === 'zhipu') {
    if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
    return zhipuControl(id) ?? NO_THINKING_CONTROL
  }
  if (provider === 'xai') {
    const base = baseModelId(id)
    if (/^grok-3-mini/.test(base)) return levelsControl(['low', 'high'], 'high', 'openai-responses-effort', 'builtin')
    if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
    return NO_THINKING_CONTROL
  }
  // openai / openai-responses / custom / codex / copilot 等：只认名称上「总是思考」的模型
  if (isAlwaysThinkingModel(id)) return alwaysControl('builtin')
  return NO_THINKING_CONTROL
}

/** 用户自定义声明 → 控件（编码方式由渠道协议决定） */
export function customThinkingControl(provider: ProviderType | undefined, modelId: string | undefined, config: ModelThinkingConfig): ThinkingControl | undefined {
  if (config.mode === 'auto') return undefined
  if (config.mode === 'none') return { ...NO_THINKING_CONTROL, source: 'custom' }
  if (config.mode === 'always') return alwaysControl('custom')
  const transport = inferReasoningTransport(provider)
  const id = lower(modelId)
  const budgetMax = Math.max(THINKING_BUDGET_MIN, Math.min(200_000, Math.round(config.budgetMax ?? THINKING_BUDGET_DEFAULT_MAX)))

  // 按协议挑编码
  let levelsEncoding: ThinkingEncoding
  let budgetEncoding: ThinkingEncoding
  if (provider === 'google') {
    levelsEncoding = getGeminiModelCapability(id) ? 'gemini-level' : 'gemini-budget'
    budgetEncoding = 'gemini-budget'
  } else if (transport === 'anthropic-messages') {
    levelsEncoding = 'anthropic-budget'
    budgetEncoding = 'anthropic-budget'
  } else if (transport === 'openai-responses') {
    levelsEncoding = 'openai-responses-effort'
    budgetEncoding = 'openai-responses-effort'
  } else if (provider === 'qwen') {
    levelsEncoding = 'qwen-thinking'
    budgetEncoding = 'qwen-thinking'
  } else if (provider === 'doubao-api') {
    levelsEncoding = 'doubao-thinking'
    budgetEncoding = 'doubao-thinking'
  } else if (provider === 'zhipu') {
    levelsEncoding = 'zai-thinking'
    budgetEncoding = 'zai-thinking'
  } else {
    // custom / OpenAI 兼容：按模型家族推断方言（qwen → enable_thinking，glm 等 → thinking.type）
    const family = detectFamilyThinkingControl(id, transport)
    const familyEncoding = family && family.encoding !== 'none' ? family.encoding : undefined
    levelsEncoding = familyEncoding ?? 'openai-reasoning-effort'
    budgetEncoding = familyEncoding === 'qwen-thinking' ? 'qwen-thinking' : 'generic-thinking'
  }
  const manual = manualThinkingEncoding(config)
  if (manual) {
    levelsEncoding = manual
    budgetEncoding = manual
  }

  if (config.mode === 'toggle') {
    const toggleEncoding = !manual && levelsEncoding === 'openai-reasoning-effort' ? 'generic-thinking' : levelsEncoding
    return toggleControl(toggleEncoding, 'custom', {
      budgetMap: { high: Math.min(16384, budgetMax) },
      effortMap: { high: 'medium', off: 'none' },
      ...(config.defaultLevel && { defaultLevel: config.defaultLevel === 'off' ? 'off' : 'high' }),
    })
  }
  if (config.mode === 'budget') {
    const defaultTokens = Math.min(budgetMax, Math.max(THINKING_BUDGET_MIN, config.defaultBudget ?? Math.min(16384, budgetMax)))
    return {
      kind: 'budget',
      levels: ['off', 'high'],
      defaultLevel: config.defaultLevel === 'off' ? 'off' : 'high',
      canDisable: true,
      encoding: budgetEncoding,
      budget: { min: THINKING_BUDGET_MIN, max: budgetMax, step: THINKING_BUDGET_STEP, defaultTokens },
      budgetMap: { high: defaultTokens },
      source: 'custom',
    }
  }
  const declared = sortLevels(config.levels?.length ? config.levels : ['off', 'low', 'medium', 'high'])
  if (levelsEncoding === 'gemini-level') {
    // Gemini 3 不能关闭
    const allowed = declared.filter((l) => l === 'minimal' || l === 'low' || l === 'medium' || l === 'high')
    return levelsControl(allowed.length ? allowed : ['low', 'high'], config.defaultLevel ?? 'high', levelsEncoding, 'custom')
  }
  return levelsControl(declared, config.defaultLevel ?? 'high', levelsEncoding, 'custom', {
    budgetMap: clampBudgetMap(budgetMax, declared),
    ...(levelsEncoding === 'openai-reasoning-effort' || levelsEncoding === 'openai-responses-effort' ? { effortMap: { off: 'none' } } : {}),
  })
}

const GENERIC_ENDPOINT_PROVIDERS: ReadonlySet<ProviderType> = new Set<ProviderType>(['custom', 'openai', 'openai-responses', 'anthropic-compatible'])
const PI_NATIVE_ENCODINGS: ReadonlySet<ThinkingEncoding> = new Set<ThinkingEncoding>(['openai-reasoning-effort', 'openai-responses-effort', 'anthropic-adaptive', 'anthropic-budget'])

/**
 * 解析最终控件。
 * - 自定义声明优先；
 * - Agent 传入 piCapability 时，档位由 Pi 给出并由 Pi 编码；
 * - 否则走内置规则表。
 */
export function resolveThinkingControl(input: ResolveThinkingControlInput): ThinkingControl {
  const custom = input.config ? customThinkingControl(input.provider, input.modelId, input.config) : undefined
  const base = custom ?? (() => {
    if (input.piCapability) {
      const builtin = detectBuiltinThinkingControl(input.provider, input.modelId)
      const control = levelsControl(input.piCapability.levels, input.piCapability.defaultLevel, 'pi', 'pi-catalog')
      if (control.kind === 'none') return builtin.kind === 'none' ? control : builtin
      // 通用端点（custom / OpenAI 兼容 / Anthropic 兼容）上 Pi 只会写 reasoning_effort / thinking；
      // 模型家族需要别的方言（qwen enable_thinking、glm thinking.type 等）时由 Proma 编码
      if (input.provider && GENERIC_ENDPOINT_PROVIDERS.has(input.provider) && builtin.source === 'builtin') {
        // 名称上明确「总是思考」的模型：catalog 给了档位也只显示「此模型总是思考」
        if (builtin.kind === 'always') return builtin
        if (isThinkingAdjustable(builtin) && !PI_NATIVE_ENCODINGS.has(builtin.encoding)) return builtin
      }
      return control
    }
    return detectBuiltinThinkingControl(input.provider, input.modelId)
  })()
  let result = base
  // 自动识别 + 手动请求格式：只替换编码，改由 Proma 编码（Agent 里会清掉 Pi 写的思考字段）
  const manual = manualThinkingEncoding(input.config)
  if (manual && !custom && isThinkingAdjustable(base) && base.encoding !== manual) {
    result = { ...base, encoding: manual, source: 'custom' }
    if (manual === 'gemini-level') {
      const allowed = base.levels.filter((l) => l === 'minimal' || l === 'low' || l === 'medium' || l === 'high')
      result = levelsControl(allowed.length ? allowed : ['low', 'high'], base.defaultLevel, manual, 'custom')
    }
  }
  // 模型级默认档位（非自定义模式下也可设置）
  const preferred = input.config?.defaultLevel
  if (preferred && isThinkingAdjustable(result) && !custom) {
    const normalized = normalizeThinkingLevel(result, preferred)
    if (normalized) return { ...result, defaultLevel: normalized }
  }
  return result
}

/**
 * 解析一次请求实际使用的选择：
 * 显式（会话里保存的） > 模型默认（ModelThinkingConfig.defaultLevel） > 全局默认 > 模型内置默认。
 */
export function resolveEffectiveThinking(
  control: ThinkingControl,
  input: { explicit?: ThinkingSelection; modelDefault?: AgentThinkingLevel; globalDefault?: AgentThinkingLevel },
): ThinkingSelection | undefined {
  if (!isThinkingAdjustable(control)) return undefined
  const explicitLevel = input.explicit?.level
  const level = explicitLevel
    ? normalizeThinkingLevel(control, explicitLevel, { explicit: true })
    : normalizeThinkingLevel(control, input.modelDefault ?? input.globalDefault ?? control.defaultLevel)
  if (!level) return undefined
  const budgetTokens = control.kind === 'budget' && level !== 'off'
    ? normalizeThinkingBudget(control, input.explicit?.budgetTokens)
    : undefined
  return { level, ...(budgetTokens !== undefined && { budgetTokens }) }
}

// ===== 检测（模型编辑页「检测」按钮） =====

export interface ThinkingProbeInput {
  /** 已保存的渠道；编辑中未保存的渠道可直接传 provider/baseUrl/apiKey（apiKey 为空时用已保存的） */
  channelId?: string
  provider?: ProviderType
  baseUrl?: string
  apiKey?: string
  modelId: string
  /** 编辑页尚未保存的思考声明；缺省用已保存的 */
  config?: ModelThinkingConfig
  /** 要检测的档位；缺省用模型默认档 */
  level?: AgentThinkingLevel
  budgetTokens?: number
}

export interface ThinkingProbeResult {
  /** supported = 服务端接受；rejected = 服务端明确拒绝思考参数；error = 其它失败（鉴权、网络等）；unavailable = 无法检测 */
  status: 'supported' | 'rejected' | 'error' | 'unavailable'
  /** 中文原因，可直接展示 */
  reason: string
  /** 服务端原始错误（截断） */
  detail?: string
  httpStatus?: number
  /** 返回流里是否出现了思考内容 */
  thinkingObserved?: boolean
  /** 实际检测的档位 */
  level?: AgentThinkingLevel
  /** 本次请求体里与思考相关的字段 */
  sentFields: Record<string, unknown>
  latencyMs: number
}

// ===== 迁移 =====

export interface LegacyThinkingSettings {
  agentThinking?: { type: 'adaptive' | 'enabled' | 'disabled' }
  agentEffort?: 'low' | 'medium' | 'high' | 'max'
  defaultOpenAIThinkingLevel?: AgentThinkingLevel
  /** null = 用户明确选择「跟随各模型默认」，不再回退旧字段 */
  defaultThinkingLevel?: AgentThinkingLevel | null
}

/**
 * Agent 新会话的全局默认档位（从旧字段迁移）。
 * 新字段优先；否则沿用最后一次的 OpenAI 默认；再否则按旧的开关 + 推理深度推导。
 * 什么都没设置时返回 undefined —— 交给各模型自己的默认档（如 GLM-5.3 默认最大）。
 */
export function migrateAgentDefaultThinkingLevel(settings: LegacyThinkingSettings): AgentThinkingLevel | undefined {
  if (settings.defaultThinkingLevel === null) return undefined
  if (isThinkingLevel(settings.defaultThinkingLevel)) return settings.defaultThinkingLevel
  if (isThinkingLevel(settings.defaultOpenAIThinkingLevel)) return settings.defaultOpenAIThinkingLevel
  if (settings.agentThinking?.type === 'disabled') return 'off'
  return settings.agentEffort
}

/** Chat 新对话的全局默认档位（从旧的 localStorage 开关 + Gemini 深度迁移） */
export function migrateChatDefaultThinkingLevel(input: {
  defaultChatThinkingLevel?: unknown
  legacyEnabled?: unknown
  legacyGeminiLevel?: unknown
}): AgentThinkingLevel {
  if (isThinkingLevel(input.defaultChatThinkingLevel)) return input.defaultChatThinkingLevel
  if (input.legacyEnabled === true) return isThinkingLevel(input.legacyGeminiLevel) ? input.legacyGeminiLevel : 'medium'
  return 'off'
}

// ===== 请求编码 =====

type Body = Record<string, unknown>

function effortFor(control: ThinkingControl, level: AgentThinkingLevel): string | null {
  const mapped = control.effortMap?.[level]
  if (mapped === null) return null
  return mapped ?? level
}

function budgetFor(control: ThinkingControl, selection: ThinkingSelection): number {
  if (control.kind === 'budget') return normalizeThinkingBudget(control, selection.budgetTokens) ?? 16384
  return control.budgetMap?.[selection.level] ?? DEFAULT_BUDGET_MAP[selection.level] ?? 16384
}

export interface ApplyThinkingOptions {
  /** Anthropic budget 模式下回答部分预留的 Token（默认 16384） */
  answerReserveTokens?: number
  /** 模型输出上限（用于给 max_tokens 封顶） */
  maxOutputTokens?: number
}

/**
 * 把选择写进请求体（返回新对象，不修改入参）。
 * selection 为 undefined 时：none/always/pi 不改；可调模型按默认档写入。
 */
export function applyThinkingToBody(
  body: Body,
  control: ThinkingControl,
  selection: ThinkingSelection | undefined,
  options: ApplyThinkingOptions = {},
): Body {
  if (control.encoding === 'none' || control.encoding === 'pi' || !isThinkingAdjustable(control)) return body
  const effective = resolveEffectiveThinking(control, { explicit: selection })
  if (!effective) return body
  const { level } = effective
  const off = level === 'off'
  const next: Body = { ...body }

  switch (control.encoding) {
    case 'openai-reasoning-effort': {
      const effort = effortFor(control, level)
      if (effort === null || effort === 'off') return body
      next.reasoning_effort = effort
      return next
    }
    case 'openai-responses-effort': {
      let effort = effortFor(control, level)
      if (control.kind === 'budget') {
        const tokens = budgetFor(control, effective)
        effort = off ? 'none' : tokens <= 4096 ? 'low' : tokens <= 12288 ? 'medium' : 'high'
      }
      if (effort === null) return body
      const existing = typeof body.reasoning === 'object' && body.reasoning !== null ? body.reasoning as Body : {}
      next.reasoning = { ...existing, effort, ...(effort !== 'none' && { summary: (existing.summary as string | undefined) ?? 'auto' }) }
      return next
    }
    case 'anthropic-adaptive': {
      delete next.output_config
      if (off) {
        next.thinking = { type: 'disabled' }
        return next
      }
      next.thinking = { type: 'adaptive', display: 'summarized' }
      const effort = effortFor(control, level)
      if (effort) next.output_config = { effort }
      ensureMaxTokens(next, 32000, options)
      return next
    }
    case 'anthropic-budget': {
      if (off) {
        delete next.thinking
        return next
      }
      const budget = budgetFor(control, effective)
      next.thinking = { type: 'enabled', budget_tokens: budget }
      ensureMaxTokens(next, budget + (options.answerReserveTokens ?? 16384), options)
      // 扩展思考与 temperature/top_k 不兼容
      delete next.temperature
      delete next.top_k
      return next
    }
    case 'deepseek-effort': {
      delete next.output_config
      if (off) {
        next.thinking = { type: 'disabled' }
        return next
      }
      const effort = effortFor(control, level)
      next.thinking = { type: 'enabled' }
      if (effort) next.output_config = { effort }
      ensureMaxTokens(next, 32000, options)
      return next
    }
    case 'gemini-level':
    case 'gemini-budget': {
      const configKey = typeof body.config === 'object' && body.config !== null && !('generationConfig' in body) ? 'config' : 'generationConfig'
      const container = { ...((body[configKey] as Body | undefined) ?? {}) }
      if (off) {
        if (control.encoding === 'gemini-budget' && control.canDisable) container.thinkingConfig = { thinkingBudget: 0 }
        else delete container.thinkingConfig
      } else if (control.encoding === 'gemini-level') {
        container.thinkingConfig = { includeThoughts: true, thinkingLevel: level.toUpperCase() }
      } else {
        container.thinkingConfig = { includeThoughts: true, thinkingBudget: budgetFor(control, effective) }
      }
      next[configKey] = container
      return next
    }
    case 'qwen-thinking': {
      next.enable_thinking = !off
      if (off) delete next.thinking_budget
      else next.thinking_budget = budgetFor(control, effective)
      return next
    }
    case 'doubao-thinking': {
      if (off) {
        next.thinking = { type: 'disabled' }
        delete next.reasoning_effort
        return next
      }
      next.thinking = { type: 'enabled' }
      if (control.kind === 'levels') {
        const effort = effortFor(control, level)
        if (effort) next.reasoning_effort = effort
      }
      return next
    }
    case 'zai-thinking': {
      if (off) {
        next.thinking = { type: 'disabled' }
        delete next.reasoning_effort
        return next
      }
      next.thinking = { type: 'enabled' }
      if (control.kind === 'levels') {
        const effort = effortFor(control, level)
        if (effort) next.reasoning_effort = effort
      }
      return next
    }
    case 'generic-thinking': {
      next.enable_thinking = !off
      if (off) delete next.thinking_budget
      else if (control.kind === 'budget') next.thinking_budget = budgetFor(control, effective)
      return next
    }
  }
}

function ensureMaxTokens(body: Body, minimum: number, options: ApplyThinkingOptions): void {
  const current = typeof body.max_tokens === 'number' ? body.max_tokens : 0
  let target = Math.max(current, minimum)
  if (options.maxOutputTokens) target = Math.min(target, options.maxOutputTokens)
  body.max_tokens = target
}
