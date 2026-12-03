/**
 * 手机版新手引导：8 步，使用真机尺寸截图（深/浅两套）+ 高亮框。
 * 由 OnboardingSwitch 在窄屏 / 触屏时替换桌面版 OnboardingView。
 */
import * as React from 'react'
import { ChevronLeft, ChevronRight, Check } from 'lucide-react'
import { CURRENT_ONBOARDING_VERSION } from '../../../electron/src/types/settings'
import { FAQ_GROUPS } from '../../../electron/src/renderer/components/onboarding/faq-content'
import shots from './assets/shots.json'

const images = import.meta.glob('./assets/*.webp', { eager: true, import: 'default' }) as Record<string, string>

type ShotStep = 'guide' | 'project' | 'files' | 'subagent' | 'automation' | 'memory' | 'tools'
type Step = ShotStep | 'faq'

interface StepDef {
  id: Step
  title: string
  paragraphs: string[]
}

const STEPS: StepDef[] = [
  { id: 'guide', title: 'Agent 与 Chat', paragraphs: ['打开应用就进入会话。顶栏左侧 ☰ 打开侧栏，中间是当前会话名，右侧 ⋯ 是更多操作。', '在侧栏顶部切换 Agent / Chat。Chat 适合快速问答；Agent 能多步规划、调用工具、读写文件。'] },
  { id: 'project', title: '工作区', paragraphs: ['点左上角 ☰，或按住 ☰ 向右拖，或从屏幕左边缘向右滑，即可拉开侧栏。', '每个工作区是一个独立项目，有自己的文件、技能和记忆。会话按工作区分组。'] },
  { id: 'files', title: '工作区文件', paragraphs: ['Agent 生成的报告、代码都保存在工作区文件里。', '在会话里点右上角 ⋯ →「工作区面板」查看和打开文件。'] },
  { id: 'subagent', title: '子会话并行', paragraphs: ['让 Agent 把大任务拆给多个子会话同时进行，最后汇总结果。', '直接说「开 3 个子会话分别研究…」即可。'] },
  { id: 'automation', title: '定时任务', paragraphs: ['在 ☰ 侧栏里点「定时任务」，可以创建每天、每周或每隔几分钟自动运行的 Agent。', '侧栏里的 Todo、日程也在这里。适合日报、资讯整理、定期检查。'] },
  { id: 'memory', title: '技能与记忆', paragraphs: ['在 ☰ 侧栏里点「MCP/Skills」管理 Skills 和 MCP，点项目下的记忆文件（AGENTS.md）查看偏好。', 'Agent 会记住你的偏好，下次对话自动带上。'] },
  { id: 'tools', title: '更多工具', paragraphs: ['会话占满全屏，消息和输入框都是全宽。右上角 ⋯ 打开菜单：工作区面板、新建会话、置顶、并排模式、常见问题。', '点遮罩、向左滑或按返回键可收起侧栏；长按消息可复制。'] },
  { id: 'faq', title: '常见问题', paragraphs: [] },
]

function useIsDark(): boolean {
  const get = (): boolean => document.documentElement.classList.contains('dark')
  const [dark, setDark] = React.useState(get)
  React.useEffect(() => {
    const mo = new MutationObserver(() => setDark(get()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => mo.disconnect()
  }, [])
  return dark
}

interface Rect { x: number; y: number; w: number; h: number }

function Shot({ step, dark }: { step: ShotStep; dark: boolean }): React.ReactElement {
  const scheme = dark ? 'dark' : 'light'
  const src = images[`./assets/${step}-${scheme}.webp`]
  const hl = (shots as { highlights: Record<string, Record<string, Rect | null>> }).highlights[step]?.[scheme] ?? null
  const ratio = `${shots.width} / ${shots.height}`
  return (
    <div className="relative mx-auto h-full max-h-full overflow-hidden rounded-[22px] border border-border/70 bg-background shadow-lg" style={{ aspectRatio: ratio }}>
      {src && <img src={src} alt="" draggable={false} className="block h-full w-full select-none object-cover" />}
      {hl && (
        <div
          className="pm-onboard-hl pointer-events-none absolute rounded-xl border-2 border-primary"
          style={{ left: `${hl.x * 100}%`, top: `${hl.y * 100}%`, width: `${hl.w * 100}%`, height: `${hl.h * 100}%`, boxShadow: '0 0 0 9999px rgba(0,0,0,0.38)' }}
        />
      )}
    </div>
  )
}

function Faq(): React.ReactElement {
  const [open, setOpen] = React.useState<string | null>(null)
  return (
    <div className="h-full overflow-y-auto overscroll-contain pr-1">
      {FAQ_GROUPS.map((g) => (
        <div key={g.topic} className="mb-4">
          <div className="mb-1.5 text-xs font-medium text-muted-foreground">{g.topic}</div>
          <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/60 bg-card">
            {g.items.map((it) => {
              const k = g.topic + it.q
              const isOpen = open === k
              return (
                <button key={k} type="button" onClick={() => setOpen(isOpen ? null : k)} className="block min-h-[44px] w-full px-3.5 py-3 text-left">
                  <div className="text-sm font-medium text-foreground">{it.q}</div>
                  {isOpen && <div className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">{it.a}</div>}
                </button>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

export interface MobileOnboardingViewProps {
  onComplete: () => void
  initialStep?: string
}

export function MobileOnboardingView({ onComplete, initialStep }: MobileOnboardingViewProps): React.ReactElement {
  const dark = useIsDark()
  const startIdx = Math.max(0, STEPS.findIndex((s) => s.id === initialStep))
  const [idx, setIdx] = React.useState(startIdx)
  const firstRun = initialStep === 'welcome' || !initialStep
  const step = STEPS[idx]!
  const last = idx === STEPS.length - 1

  const finish = async (): Promise<void> => {
    try {
      await window.electronAPI.updateSettings({ onboardingCompleted: true, onboardingVersion: CURRENT_ONBOARDING_VERSION })
    } catch { /* 仍然进入主界面 */ }
    onComplete()
  }
  const go = (d: number): void => setIdx((i) => Math.min(STEPS.length - 1, Math.max(0, i + d)))

  // 安卓返回键：上一步（引导期间主界面未挂载，直接接管返回键）
  React.useEffect(() => {
    const w = window as unknown as { __promaMobileBack?: () => boolean }
    const h = (): boolean => { if (idx > 0) { go(-1); return true } return false }
    w.__promaMobileBack = h
    return () => { if (w.__promaMobileBack === h) delete w.__promaMobileBack }
  }, [idx])

  // 左右滑动切换
  const touch = React.useRef<{ x: number; y: number } | null>(null)
  const onTouchStart = (e: React.TouchEvent): void => { const t = e.touches[0]; if (t) touch.current = { x: t.clientX, y: t.clientY } }
  const onTouchEnd = (e: React.TouchEvent): void => {
    const s = touch.current; touch.current = null
    const t = e.changedTouches[0]
    if (!s || !t || step.id === 'faq') return
    const dx = t.clientX - s.x, dy = t.clientY - s.y
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1)
  }

  return (
    <div
      data-testid="pm-onboarding"
      className="flex h-full w-full flex-col bg-background text-foreground"
      style={{ paddingTop: 'calc(var(--pm-sat, 0px) + 8px)', paddingBottom: 'calc(var(--pm-sab, 0px) + 12px)' }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <div className="flex h-11 shrink-0 items-center justify-between px-4">
        <div className="text-xs text-muted-foreground">{firstRun && idx === 0 ? '欢迎使用 Proma' : `${idx + 1} / ${STEPS.length}`}</div>
        {!last && (
          <button type="button" data-testid="pm-onboarding-skip" onClick={() => void finish()} className="min-h-[44px] px-2 text-sm text-muted-foreground">
            跳过
          </button>
        )}
      </div>
      <div className="shrink-0 px-5 pb-3">
        <h1 className="text-xl font-semibold">{step.title}</h1>
        {step.paragraphs.map((p) => (
          <p key={p} className="mt-1.5 text-[14px] leading-relaxed text-muted-foreground">{p}</p>
        ))}
      </div>
      <div className="min-h-0 flex-1 px-5">
        {step.id === 'faq' ? <Faq /> : <Shot step={step.id} dark={dark} />}
      </div>
      <div className="flex shrink-0 justify-center gap-1.5 py-3" aria-hidden>
        {STEPS.map((s, i) => (
          <span key={s.id} className={i === idx ? 'h-1.5 w-4 rounded-full bg-primary' : 'h-1.5 w-1.5 rounded-full bg-muted-foreground/30'} />
        ))}
      </div>
      <div className="flex shrink-0 gap-3 px-5">
        {idx > 0 && (
          <button type="button" onClick={() => go(-1)} className="flex h-12 flex-1 items-center justify-center gap-1 rounded-xl border border-border text-sm">
            <ChevronLeft className="size-4" />上一步
          </button>
        )}
        <button
          type="button"
          data-testid="pm-onboarding-next"
          onClick={() => (last ? void finish() : go(1))}
          className="flex h-12 flex-[2] items-center justify-center gap-1 rounded-xl bg-primary text-sm font-medium text-primary-foreground"
        >
          {last ? <><Check className="size-4" />开始使用</> : <>下一步<ChevronRight className="size-4" /></>}
        </button>
      </div>
    </div>
  )
}
