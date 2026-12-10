/**
 * SubagentSettings —「子代理」设置
 *
 * Agent 模式下主 Agent 可用 dispatch_subagents 把任务拆给多个子代理并行完成。这里设置：
 * 并发（轻量 / 完整，1–500）、全力模式、自适应并发、子代理模型、质检、看门狗、辩论、单个子代理轮次上限。
 * 设置保存在内核 ~/.proma/subagents.json，运行中修改立即生效（并发调整影响后续排队的子代理）。
 */
import * as React from 'react'
import { Loader2, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { SUBAGENT_HARD_MAX, SUBAGENT_IPC, SUBAGENT_FULL_DEFAULT_CAP, type SubagentModelRef, type SubagentSettings as Settings } from '@proma/shared'
import { ConfirmDialog } from '../ui/confirm-dialog'
import { SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsToggle } from './primitives'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'

interface ModelOption extends SubagentModelRef { label: string; provider: string }
interface View { settings: Settings; models: ModelOption[] }

const FOLLOW = '__follow__'
const AUTO = '__auto__'
const refValue = (r: SubagentModelRef | null, empty: string): string => (r ? `${r.channelId}::${r.modelId}` : empty)
function parseRef(v: string): SubagentModelRef | null {
  const i = v.indexOf('::')
  return i > 0 ? { channelId: v.slice(0, i), modelId: v.slice(i + 2) } : null
}

/** 数字输入：本地草稿，失焦 / 回车时保存（超出范围由内核夹紧后回显） */
function NumberField({ label, description, value, onCommit, suffix }: { label: string; description?: string; value: number; onCommit: (n: number) => void; suffix?: string }): React.ReactElement {
  const [draft, setDraft] = React.useState(String(value))
  React.useEffect(() => { setDraft(String(value)) }, [value])
  const commit = (): void => {
    const n = Number(draft)
    if (!Number.isFinite(n) || draft.trim() === '') { setDraft(String(value)); return }
    if (n !== value) onCommit(n)
  }
  return (
    <div onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur?.() }}>
      <SettingsInput label={suffix ? `${label}（${suffix}）` : label} description={description} value={draft} type="number" onChange={setDraft} onBlur={commit} />
    </div>
  )
}

export function SubagentSettings(): React.ReactElement {
  const [view, setView] = React.useState<View | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [warnOpen, setWarnOpen] = React.useState(false)

  React.useEffect(() => {
    androidInvoke<View>(SUBAGENT_IPC.GET_SETTINGS).then(setView).catch((e) => setError(cleanIpcError(e)))
  }, [])

  const save = async (patch: Record<string, unknown>): Promise<void> => {
    try {
      setView(await androidInvoke<View>(SUBAGENT_IPC.SET_SETTINGS, patch))
    } catch (e) {
      toast.error(cleanIpcError(e))
    }
  }

  if (error) return <div className="text-sm text-destructive">{error}</div>
  if (!view) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取…</div>

  const s = view.settings
  const fullCap = s.fullPower ? SUBAGENT_HARD_MAX : SUBAGENT_FULL_DEFAULT_CAP
  const modelOptions = view.models.map((m) => ({ value: refValue(m, ''), label: m.label }))
  const subOptions = [{ value: FOLLOW, label: '跟随当前对话模型' }, ...modelOptions]
  const qaOptions = [{ value: AUTO, label: '自动（优先与子代理不同的模型）' }, ...modelOptions]
  const known = (r: SubagentModelRef | null, empty: string): string => {
    const v = refValue(r, empty)
    return v === empty || modelOptions.some((o) => o.value === v) ? v : empty
  }

  const toggleFullPower = (on: boolean): void => {
    if (on && !s.fullPowerWarned) { setWarnOpen(true); return }
    void save({ fullPower: on })
  }

  return (
    <div className="space-y-8" data-testid="pm-subagent-settings">
      <SettingsSection title="子代理" description="Agent 模式下，主 Agent 可以把大任务拆成多个子任务，派出子代理并行完成，等全部结束后汇总。轻量子代理只用模型和联网；完整子代理还能读写工作区文件、运行命令。子代理不能再派子代理。">
        <SettingsCard>
          <SettingsToggle label="启用子代理" description="关闭后 Agent 不会看到派子代理的工具。" checked={s.enabled} onCheckedChange={(v) => void save({ enabled: v })} />
          <SettingsSelect label="子代理模型" value={known(s.model, FOLLOW)} options={subOptions}
            onValueChange={(v) => void save({ model: v === FOLLOW ? null : parseRef(v) })}
            description="默认与当前对话用同一个模型；可以指定一个更便宜的模型专门给子代理用。" />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="并发" description={`同时运行的子代理数量，多出来的排队。轻量 1–${SUBAGENT_HARD_MAX}；完整子代理会占用本机 CPU 和存储，默认最多 ${SUBAGENT_FULL_DEFAULT_CAP} 个，开启全力模式后可到 ${SUBAGENT_HARD_MAX}。`}>
        <SettingsCard>
          <NumberField label="轻量子代理并发" suffix={`1–${SUBAGENT_HARD_MAX}`} value={s.lightConcurrency} onCommit={(n) => void save({ lightConcurrency: n })} />
          <NumberField label="完整子代理并发" suffix={`1–${fullCap}`} value={s.fullConcurrency} onCommit={(n) => void save({ fullConcurrency: n })} />
          <SettingsToggle label="自适应并发" description="遇到限流（429）自动减半，恢复后逐步加回（AIMD）。全力模式下不生效。" checked={s.adaptive} disabled={s.fullPower} onCheckedChange={(v) => void save({ adaptive: v })} />
          <SettingsToggle label="全力模式" description="并发上限都放开到 500，不自适应降速（只在真正遇到 429 时短暂退避），派出 50 个以上也不再确认。token 消耗和限流风险都会明显增加。" checked={s.fullPower} onCheckedChange={toggleFullPower} />
          {s.fullPower && (
            <SettingsRow label="全力模式已开启" icon={<Zap className="size-4 text-amber-500" />} description="留意模型服务商的速率限制和账单。" />
          )}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="质检" description="质检员按「切题、不编造、引用来源、格式正确」检查子代理的结果，不合格的打回并说明原因让子代理重做。结果很多时抽查；标为重要的任务全部检查。">
        <SettingsCard>
          <SettingsToggle label="启用质检" checked={s.qa.enabled} onCheckedChange={(v) => void save({ qa: { enabled: v } })} />
          <SettingsSelect label="质检模型" value={known(s.qa.model, AUTO)} options={qaOptions} disabled={!s.qa.enabled}
            onValueChange={(v) => void save({ qa: { model: v === AUTO ? null : parseRef(v) } })}
            description="用和子代理不同的模型能发现更多问题；只有一个模型时用同一个。" />
          <NumberField label="抽查比例" suffix="%" value={Math.round(s.qa.sampleRate * 100)} onCommit={(n) => void save({ qa: { sampleRate: n / 100 } })} description="超过 10 个结果时按比例抽查；低置信度、格式不对、联网却没给来源的结果总会检查。" />
          <NumberField label="最多打回重做" suffix="次" value={s.qa.maxRedo} onCommit={(n) => void save({ qa: { maxRedo: n } })} />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="看门狗" description="监控运行中的子代理：卡住、超时、原地打转、偏离任务、token 消耗过快、重复劳动。可以提醒、重新分派或停止。">
        <SettingsCard>
          <SettingsToggle label="启用看门狗" checked={s.watchdog.enabled} onCheckedChange={(v) => void save({ watchdog: { enabled: v } })} />
          <NumberField label="无进展视为卡住" suffix="秒" value={s.watchdog.stuckSeconds} onCommit={(n) => void save({ watchdog: { stuckSeconds: n } })} />
          <NumberField label="单个子代理超时" suffix="分钟" value={s.watchdog.timeoutMinutes} onCommit={(n) => void save({ watchdog: { timeoutMinutes: n } })} />
          <NumberField label="单个子代理 token 上限" value={s.watchdog.perTaskTokenBudget} onCommit={(n) => void save({ watchdog: { perTaskTokenBudget: n } })} />
          <NumberField label="每分钟 token 告警" suffix="0 = 不限" value={s.watchdog.burnRatePerMinute} onCommit={(n) => void save({ watchdog: { burnRatePerMinute: n } })} />
          <NumberField label="单次运行 token 预算" suffix="0 = 不限" value={s.watchdog.runTokenBudget} onCommit={(n) => void save({ watchdog: { runTokenBudget: n } })} />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="高级" description="投票：主 Agent 可以让 3–5 个子代理独立回答同一问题，按多数取答案。">
        <SettingsCard>
          <SettingsToggle label="分歧时辩论" description="投票不一致且质检无法裁定时，让子代理看到彼此答案再答一轮。最后手段，额外消耗 token，默认关闭。" checked={s.debate} onCheckedChange={(v) => void save({ debate: v })} />
          <NumberField label="轻量子代理最多轮次" value={s.maxTurns.light} onCommit={(n) => void save({ maxTurns: { light: n } })} />
          <NumberField label="完整子代理最多轮次" value={s.maxTurns.full} onCommit={(n) => void save({ maxTurns: { full: n } })} />
        </SettingsCard>
      </SettingsSection>

      <ConfirmDialog
        open={warnOpen}
        onOpenChange={setWarnOpen}
        title="开启全力模式？"
        description="全力模式下并发可以设到 500，不再自适应降速，派出 50 个以上子代理也不再确认。大量并发会快速消耗 token，也更容易触发模型服务商的限流。这个提示只显示一次。"
        confirmLabel="开启"
        variant="default"
        onConfirm={async () => { await save({ fullPower: true, fullPowerWarned: true }); setWarnOpen(false) }}
      />
    </div>
  )
}
