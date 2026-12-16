/**
 * 英语学习模式下挂在每条消息下方的工具：
 * - 「翻译」按钮：点开在消息下方显示整条中文翻译，再点收起（默认不显示）
 * - 助手回复完成后在后台预翻译（整段译文 + 词义表），之后点词 / 翻译瞬时显示
 * - 用户发送的英文：后台语法检查，有错误时在消息下方显示「原句 → 改正」
 * 出错时显示可重试的提示，不影响对话。
 */
import * as React from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { AlertCircle, Languages, Loader2, RotateCcw, SpellCheck2 } from 'lucide-react'
import { englishLearningAtom } from '@/atoms/language-learning'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { MessageResponse } from '@/components/ai-elements/message'
import { cn } from '@/lib/utils'
import {
  cachedGrammar, cachedTranslation, checkGrammar, getEntry, isMostlyEnglish, prepareInBackground, toLearningError, translate,
  type GrammarCorrection, type LearningErrorInfo,
} from './learning-client'

interface LearningMessageToolsProps {
  messageId: string
  role: 'user' | 'assistant'
  text: string
  /** 消息时间（毫秒）：只对开启学习模式之后的新消息做后台处理 */
  createdAt?: number
  /** 仍在流式输出时不处理 */
  streaming?: boolean
  className?: string
}

function ErrorLine({ error, onRetry }: { error: LearningErrorInfo; onRetry: () => void }): React.ReactElement {
  const setSettingsOpen = useSetAtom(settingsOpenAtom)
  const setTab = useSetAtom(settingsTabAtom)
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-destructive" role="alert" data-i18n>
      <AlertCircle className="size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{error.message}</span>
      {error.code === 'NO_MODEL' ? (
        <button type="button" className="underline underline-offset-2 hover:text-destructive/80" onClick={() => { setTab('language'); setSettingsOpen(true) }}>
          去设置
        </button>
      ) : (
        <button type="button" className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-destructive/80" onClick={onRetry}>
          <RotateCcw className="size-3" />重试
        </button>
      )}
    </div>
  )
}

function GrammarCard({ corrections }: { corrections: GrammarCorrection[] }): React.ReactElement {
  return (
    <div className="learning-grammar rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-[13px]" data-testid="learning-grammar">
      <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
        <SpellCheck2 className="size-3.5" />
        <span>语法纠正</span>
      </div>
      <ul className="space-y-1.5">
        {corrections.map((c, i) => (
          <li key={i} className="min-w-0 break-words" data-no-i18n>
            <span className="text-destructive/90 line-through decoration-destructive/60">{c.original}</span>
            <span className="mx-1.5 text-muted-foreground">→</span>
            <span className="font-medium text-emerald-600 dark:text-emerald-400">{c.corrected}</span>
            {c.note && <span className="block text-xs text-muted-foreground">{c.note}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function LearningMessageTools({ messageId, role, text, createdAt, streaming, className }: LearningMessageToolsProps): React.ReactElement | null {
  const settings = useAtomValue(englishLearningAtom)
  const english = React.useMemo(() => isMostlyEnglish(text), [text])
  const fresh = !!settings.enabledAt && (createdAt ?? 0) >= settings.enabledAt - 5_000
  const active = settings.enabled && english && !streaming && !!text.trim()

  const [open, setOpen] = React.useState(false)
  const [translation, setTranslation] = React.useState<string | undefined>(() => cachedTranslation(messageId, text))
  const [loading, setLoading] = React.useState(false)
  const [error, setError] = React.useState<LearningErrorInfo | null>(null)
  const [grammar, setGrammar] = React.useState<GrammarCorrection[] | undefined>(() => cachedGrammar(messageId, text))
  const [grammarError, setGrammarError] = React.useState<LearningErrorInfo | null>(null)

  // 读取已有缓存（不发请求）；新回复完成后后台预翻译
  React.useEffect(() => {
    if (!active) return
    let cancelled = false
    void getEntry(messageId, text).then((entry) => {
      if (cancelled) return
      if (entry?.translation) setTranslation(entry.translation)
      if (entry?.grammar) setGrammar(entry.grammar)
      if (role === 'assistant' && fresh && !entry?.translation) prepareInBackground(messageId, text)
    })
    return () => { cancelled = true }
  }, [active, fresh, messageId, role, text])

  const runGrammar = React.useCallback(() => {
    setGrammarError(null)
    checkGrammar(messageId, text).then(setGrammar).catch((e) => setGrammarError(toLearningError(e)))
  }, [messageId, text])

  // 用户发送的新英文消息：后台语法检查
  React.useEffect(() => {
    if (!active || role !== 'user' || !fresh || grammar) return
    runGrammar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, role, fresh, messageId, text])

  const runTranslate = React.useCallback(() => {
    setLoading(true)
    setError(null)
    translate(messageId, text)
      .then((t) => setTranslation(t))
      .catch((e) => setError(toLearningError(e)))
      .finally(() => setLoading(false))
  }, [messageId, text])

  const toggle = (): void => {
    const next = !open
    setOpen(next)
    if (next && !translation && !loading) runTranslate()
  }

  if (!active) return null

  return (
    <div className={cn('learning-tools flex min-w-0 flex-col gap-1.5 pl-[46px]', className)} data-testid="learning-tools">
      {role === 'user' && grammar && grammar.length > 0 && <GrammarCard corrections={grammar} />}
      {role === 'user' && grammarError && <ErrorLine error={grammarError} onRetry={runGrammar} />}
      <div className={cn('flex', role === 'user' && 'justify-end')}>
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          data-testid="learning-translate"
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground',
            open && 'bg-muted text-foreground',
          )}
        >
          <Languages className="size-3.5" />
          {open ? '收起翻译' : '翻译'}
        </button>
      </div>
      {open && (
        <div className="learning-translation min-w-0 rounded-lg border border-border/60 bg-muted/30 px-3 py-2" data-testid="learning-translation">
          {loading && !translation ? (
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              <span data-i18n>翻译中…</span>
            </div>
          ) : error && !translation ? (
            <ErrorLine error={error} onRetry={runTranslate} />
          ) : translation ? (
            <MessageResponse className="text-[0.95em]">{translation}</MessageResponse>
          ) : null}
        </div>
      )}
    </div>
  )
}
