/**
 * 模型编辑页：思考深度声明（ChannelModel.thinking）。
 *
 * - 自动识别：按模型 ID 推断（自定义 / 中转 / 自建渠道也适用），这里展示识别结果；
 * - 手动声明：不支持 / 总是思考 / 仅开关 / 档位（勾选可用档位）/ Token 预算（上限），以及请求方言；
 * - 默认档位：该模型新会话的默认深度（任何模式都可设）；
 * - 「检测」：用渠道真实发一条极小请求，看服务端是否接受思考参数，并可按结果保存。
 * 手动声明优先于自动识别。
 */
import * as React from 'react'
import { Brain, CheckCircle2, Loader2, Radar, XCircle, AlertTriangle } from 'lucide-react'
import {
  formatTokens,
  manualThinkingEncoding,
  MANUAL_THINKING_ENCODINGS,
  resolveThinkingControl,
  THINKING_LEVEL_LABELS,
  THINKING_LEVEL_ORDER,
  type AgentThinkingLevel,
  type ModelThinkingConfig,
  type ProviderType,
  type ThinkingControl,
  type ThinkingEncoding,
  type ThinkingProbeResult,
} from '@proma/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { probeThinking } from '@/lib/thinking-api'
import { cn } from '@/lib/utils'

type Mode = ModelThinkingConfig['mode']
/** 编辑中的声明（encoding 只接受 MANUAL_THINKING_ENCODINGS 里的值） */
type EditableConfig = ModelThinkingConfig

const MODE_OPTIONS: Array<{ value: Mode; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'none', label: '不支持' },
  { value: 'always', label: '总是思考' },
  { value: 'toggle', label: '仅开关' },
  { value: 'levels', label: '档位' },
  { value: 'budget', label: 'Token 预算' },
]

/** 请求方言的显示名；可选值以 shared 的 MANUAL_THINKING_ENCODINGS 为准（新增值没有名字时直接显示原值） */
const ENCODING_LABELS: Partial<Record<ThinkingEncoding, string>> = {
  'openai-reasoning-effort': 'OpenAI · reasoning_effort',
  'openai-responses-effort': 'OpenAI Responses · reasoning.effort',
  'anthropic-adaptive': 'Anthropic · adaptive + effort',
  'anthropic-budget': 'Anthropic · budget_tokens',
  'deepseek-effort': 'DeepSeek · thinking + effort',
  'gemini-level': 'Gemini · thinkingLevel',
  'gemini-budget': 'Gemini · thinkingBudget',
  'qwen-thinking': 'Qwen · enable_thinking / thinking_budget',
  'doubao-thinking': '豆包 · thinking.type',
  'zai-thinking': '智谱 / Kimi · thinking.type',
  'generic-thinking': '通用 · enable_thinking',
}

const ENCODING_OPTIONS: Array<{ value: ThinkingEncoding | ''; label: string }> = [
  { value: '', label: '按渠道协议 / 模型自动' },
  ...MANUAL_THINKING_ENCODINGS.map((value) => ({ value, label: ENCODING_LABELS[value] ?? value })),
]

const KIND_LABELS: Record<ThinkingControl['kind'], string> = {
  none: '不支持思考',
  always: '总是思考',
  toggle: '仅开关',
  levels: '档位',
  budget: 'Token 预算',
}

/** 控件的一句话摘要（列表行与「自动识别」说明用）。 */
export function describeThinkingControl(control: ThinkingControl): string {
  if (control.kind === 'levels') {
    return `档位：${control.levels.map((l) => (l === 'off' ? '不思考' : THINKING_LEVEL_LABELS[l])).join(' / ')}`
  }
  if (control.kind === 'budget' && control.budget) {
    return `Token 预算 ${formatTokens(control.budget.min)}–${formatTokens(control.budget.max)}${control.canDisable ? '，可关闭' : ''}`
  }
  if (control.kind === 'toggle') return control.canDisable ? '仅开关' : '总是思考'
  return KIND_LABELS[control.kind]
}

interface ChipProps {
  selected: boolean
  onClick: () => void
  children: React.ReactNode
  testId?: string
}

function Chip({ selected, onClick, children, testId }: ChipProps): React.ReactElement {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-pm-chip={testId}
      onClick={onClick}
      className={cn(
        'min-h-8 rounded-md border px-2.5 text-xs transition-colors',
        selected ? 'border-primary/60 bg-primary/10 font-medium text-foreground' : 'border-border/70 text-muted-foreground hover:bg-accent',
      )}
    >
      {children}
    </button>
  )
}

export interface ModelThinkingEditorProps {
  provider: ProviderType
  modelId: string
  config: ModelThinkingConfig | undefined
  onChange: (config: ModelThinkingConfig | undefined) => void
  /** 检测用的连接信息：已保存渠道传 channelId；新建中的渠道传 baseUrl / apiKey */
  probeTarget: { channelId?: string; baseUrl: string; apiKey?: string }
}

export function ModelThinkingEditor({ provider, modelId, config, onChange, probeTarget }: ModelThinkingEditorProps): React.ReactElement {
  const draft: EditableConfig = (config as EditableConfig | undefined) ?? { mode: 'auto' }
  const autoControl = React.useMemo(() => resolveThinkingControl({ provider, modelId }), [provider, modelId])
  const effective = React.useMemo(() => resolveThinkingControl({ provider, modelId, config: draft }), [provider, modelId, draft])
  // auto 模式下只有自动识别出可调控件时，单换方言才有意义（不支持 / 总是思考时需先声明模式）
  const showEncoding = draft.mode === 'toggle' || draft.mode === 'levels' || draft.mode === 'budget'
    || (draft.mode === 'auto' && (autoControl.kind === 'levels' || autoControl.kind === 'toggle' || autoControl.kind === 'budget'))
  const [probing, setProbing] = React.useState(false)
  const [probe, setProbe] = React.useState<ThinkingProbeResult | null>(null)

  const update = (patch: Partial<EditableConfig>): void => {
    const next: EditableConfig = { ...draft, ...patch }
    // 去掉空字段；完全是默认（auto 且无默认档）时清除声明
    for (const key of Object.keys(next) as Array<keyof EditableConfig>) {
      if (next[key] === undefined) delete next[key]
    }
    if (next.mode === 'auto' && next.defaultLevel === undefined && next.encoding === undefined) onChange(undefined)
    else onChange(next)
    setProbe(null)
  }

  const setMode = (mode: Mode): void => {
    if (mode === 'levels') {
      const levels = draft.levels?.length ? draft.levels : (autoControl.kind === 'levels' ? [...autoControl.levels] : ['off', 'low', 'medium', 'high'] as AgentThinkingLevel[])
      update({ mode, levels })
    } else if (mode === 'budget') {
      update({ mode, budgetMax: draft.budgetMax ?? autoControl.budget?.max ?? 32768 })
    } else {
      // 不支持 / 总是思考时没有思考字段可写；auto 下只有识别出可调控件时才保留方言
      const keepEncoding = mode === 'toggle' || (mode === 'auto' && (autoControl.kind === 'levels' || autoControl.kind === 'toggle' || autoControl.kind === 'budget'))
      update({ mode, ...(keepEncoding ? {} : { encoding: undefined }) })
    }
  }

  const toggleLevel = (level: AgentThinkingLevel): void => {
    const current = new Set(draft.levels ?? [])
    if (current.has(level)) current.delete(level)
    else current.add(level)
    const levels = THINKING_LEVEL_ORDER.filter((l) => current.has(l))
    if (levels.filter((l) => l !== 'off').length === 0) return // 至少保留一个思考档位
    update({ levels })
  }

  const runProbe = async (): Promise<void> => {
    setProbing(true)
    setProbe(null)
    try {
      const result = await probeThinking({
        ...(probeTarget.channelId ? { channelId: probeTarget.channelId } : {}),
        provider,
        baseUrl: probeTarget.baseUrl,
        ...(probeTarget.apiKey ? { apiKey: probeTarget.apiKey } : {}),
        modelId,
        config: draft,
      })
      setProbe(result)
    } catch (error) {
      setProbe({ status: 'error', reason: error instanceof Error ? error.message : String(error), sentFields: {}, latencyMs: 0 })
    } finally {
      setProbing(false)
    }
  }

  /** 按检测结果保存声明 */
  const applyProbe = (): void => {
    if (!probe) return
    if (probe.status === 'rejected') {
      update({ mode: 'none' })
      return
    }
    if (probe.status !== 'supported') return
    // 自动识别被确认：固化为手动声明（之后不随识别规则变化）
    if (draft.mode === 'auto') {
      if (effective.kind === 'levels') update({ mode: 'levels', levels: [...effective.levels] })
      else if (effective.kind === 'budget') update({ mode: 'budget', budgetMax: effective.budget?.max })
      else if (effective.kind === 'none') update({ mode: 'always' })
      else update({ mode: effective.kind })
    }
    setProbe(null)
  }

  const defaultChoices: AgentThinkingLevel[] = effective.kind === 'levels' ? [...effective.levels] : effective.kind === 'toggle' || effective.kind === 'budget' ? (effective.canDisable ? ['off', 'high'] : ['high']) : []

  return (
    <div className="space-y-3 rounded-lg border border-border/60 bg-muted/30 p-3" data-pm-model-thinking-editor={modelId}>
      <div className="flex items-start gap-2">
        <Brain size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 text-xs text-muted-foreground">
          <span className="text-foreground/80">自动识别：</span>{describeThinkingControl(autoControl)}
          {draft.mode !== 'auto' && (
            <span className="block">
              <span className="text-foreground/80">当前生效：</span>{describeThinkingControl(effective)}（手动声明优先）
            </span>
          )}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-foreground/80">控制方式</div>
        <div className="flex flex-wrap gap-1.5">
          {MODE_OPTIONS.map((option) => (
            <Chip key={option.value} testId={`mode-${option.value}`} selected={draft.mode === option.value} onClick={() => setMode(option.value)}>
              {option.label}
            </Chip>
          ))}
        </div>
      </div>

      {draft.mode === 'levels' && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-foreground/80">可用档位</div>
          <div className="flex flex-wrap gap-1.5">
            {THINKING_LEVEL_ORDER.map((level) => (
              <Chip key={level} testId={`level-${level}`} selected={draft.levels?.includes(level) ?? false} onClick={() => toggleLevel(level)}>
                {level === 'off' ? '不思考' : THINKING_LEVEL_LABELS[level]}
              </Chip>
            ))}
          </div>
        </div>
      )}

      {draft.mode === 'budget' && (
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-xs">
            <span className="font-medium text-foreground/80">预算上限（tokens）</span>
            <Input
              type="number"
              inputMode="numeric"
              min={1024}
              step={1024}
              value={draft.budgetMax ?? ''}
              onChange={(e) => update({ budgetMax: e.target.value ? Number(e.target.value) : undefined })}
              className="h-8 text-xs"
            />
          </label>
          <label className="space-y-1 text-xs">
            <span className="font-medium text-foreground/80">默认预算</span>
            <Input
              type="number"
              inputMode="numeric"
              min={1024}
              step={1024}
              value={draft.defaultBudget ?? ''}
              placeholder="16384"
              onChange={(e) => update({ defaultBudget: e.target.value ? Number(e.target.value) : undefined })}
              className="h-8 text-xs"
            />
          </label>
        </div>
      )}

      {showEncoding && (
        <label className="block space-y-1 text-xs">
          <span className="font-medium text-foreground/80">请求方言</span>
          <select
            value={manualThinkingEncoding(draft) ?? ''}
            onChange={(e) => {
              const value = e.target.value as ThinkingEncoding | ''
              update({ encoding: value && MANUAL_THINKING_ENCODINGS.includes(value) ? value : undefined })
            }}
            className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
            data-pm-thinking-encoding=""
          >
            {ENCODING_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <span className="block text-[11px] text-muted-foreground">
            {draft.mode === 'auto'
              ? `自动识别为「${describeThinkingControl(autoControl)}」，写法：${ENCODING_LABELS[autoControl.encoding] ?? '按渠道协议'}。网关实际用别的写法时在这里改。`
              : '中转 / 自建网关后面接的模型和渠道协议不同时，在这里指定思考参数的写法。'}
          </span>
        </label>
      )}

      {defaultChoices.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-foreground/80">新会话默认档位</div>
          <div className="flex flex-wrap gap-1.5">
            <Chip testId="default-inherit" selected={draft.defaultLevel === undefined} onClick={() => update({ defaultLevel: undefined })}>跟随全局</Chip>
            {defaultChoices.map((level) => (
              <Chip key={level} testId={`default-${level}`} selected={draft.defaultLevel === level} onClick={() => update({ defaultLevel: level })}>
                {level === 'off' ? '不思考' : effective.kind === 'levels' ? THINKING_LEVEL_LABELS[level] : '思考'}
              </Chip>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => { void runProbe() }} disabled={probing} data-pm-thinking-probe="">
            {probing ? <Loader2 size={12} className="animate-spin" /> : <Radar size={12} />}
            <span>检测</span>
          </Button>
          <span className="text-[11px] text-muted-foreground">发一条极小的真实请求，看接口是否接受思考参数</span>
        </div>
        {probe && (
          <div
            className={cn(
              'space-y-1.5 rounded-md border px-2.5 py-2 text-xs',
              probe.status === 'supported' ? 'border-emerald-500/40 bg-emerald-500/5' : probe.status === 'rejected' ? 'border-destructive/40 bg-destructive/5' : 'border-amber-500/40 bg-amber-500/5',
            )}
            data-pm-thinking-probe-result={probe.status}
          >
            <div className="flex items-start gap-1.5">
              {probe.status === 'supported' ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-600" />
                : probe.status === 'rejected' ? <XCircle size={13} className="mt-0.5 shrink-0 text-destructive" />
                  : <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600" />}
              <span className="text-foreground/85">
                {probe.reason}
                {probe.status === 'supported' && probe.thinkingObserved !== undefined && (probe.thinkingObserved ? '（返回了思考内容）' : '（未看到思考内容）')}
                {probe.latencyMs > 0 ? ` · ${probe.latencyMs} ms` : ''}
              </span>
            </div>
            {Object.keys(probe.sentFields).length > 0 && (
              <code className="block break-all rounded bg-background/70 px-1.5 py-1 font-mono text-[10.5px] text-muted-foreground">
                {JSON.stringify(probe.sentFields)}
              </code>
            )}
            {probe.detail && <div className="break-all text-[11px] text-muted-foreground">{probe.detail}</div>}
            {(probe.status === 'rejected' || (probe.status === 'supported' && draft.mode === 'auto')) && (
              <Button type="button" size="sm" className="h-7 text-xs" onClick={applyProbe} data-pm-thinking-probe-apply="">
                {probe.status === 'rejected' ? '保存为「不支持」' : '保存检测结果'}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
