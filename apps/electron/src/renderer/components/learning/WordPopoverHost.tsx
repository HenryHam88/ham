/**
 * 点词释义弹层（全局一个）：点击消息里 .lw 单词 → 只显示该词在语境中的中文意思。
 * 先查内存 / 磁盘缓存（预翻译的词义表），没有再按需请求并缓存；出错可重试。
 */
import * as React from 'react'
import { createPortal } from 'react-dom'
import { useAtomValue } from 'jotai'
import { Loader2, RotateCcw } from 'lucide-react'
import { learningEnabledAtom } from '@/atoms/language-learning'
import { t } from '@/lib/i18n/dom-i18n'
import { cachedWord, lookupWord, messageTextRegistry, toLearningError } from './learning-client'

interface PopState {
  messageId: string
  word: string
  context: string
  rect: { left: number; top: number; bottom: number; width: number }
  meaning?: string
  error?: string
  loading: boolean
  /** 点击序号：防止旧请求覆盖新弹层 */
  seq: number
}

const BLOCK_SELECTOR = 'p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, dd, dt'

export function WordPopoverHost(): React.ReactElement | null {
  const enabled = useAtomValue(learningEnabledAtom)
  const [pop, setPop] = React.useState<PopState | null>(null)
  const seqRef = React.useRef(0)
  const activeEl = React.useRef<HTMLElement | null>(null)

  const load = React.useCallback((state: PopState) => {
    const text = messageTextRegistry.get(state.messageId) ?? state.context
    const hit = cachedWord(state.messageId, text, state.word)
    if (hit) { setPop({ ...state, meaning: hit, loading: false }); return }
    setPop({ ...state, loading: true, error: undefined })
    lookupWord(state.messageId, text, state.word, state.context)
      .then((meaning) => setPop((cur) => (cur && cur.seq === state.seq ? { ...cur, meaning, loading: false } : cur)))
      .catch((e) => setPop((cur) => (cur && cur.seq === state.seq ? { ...cur, error: toLearningError(e).message, loading: false } : cur)))
  }, [])

  React.useEffect(() => {
    if (!enabled) { setPop(null); return }
    const clear = (): void => {
      activeEl.current?.classList.remove('lw-active')
      activeEl.current = null
      setPop(null)
    }
    const onClick = (e: MouseEvent): void => {
      const target = e.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-word-popover]')) return
      const span = target.closest('.lw') as HTMLElement | null
      const scope = span?.closest('[data-learn-id]') as HTMLElement | null
      // 链接里的单词保留链接行为；有选中文字时不弹
      if (!span || !scope || span.closest('a') || (window.getSelection()?.toString() ?? '').trim()) { if (activeEl.current) clear(); return }
      const r = span.getBoundingClientRect()
      const block = span.closest(BLOCK_SELECTOR) ?? scope
      activeEl.current?.classList.remove('lw-active')
      span.classList.add('lw-active')
      activeEl.current = span
      const seq = ++seqRef.current
      load({
        messageId: scope.dataset.learnId ?? '',
        word: span.textContent ?? '',
        context: (block.textContent ?? '').slice(0, 1200),
        rect: { left: r.left, top: r.top, bottom: r.bottom, width: r.width },
        loading: true,
        seq,
      })
    }
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') clear() }
    const onScroll = (e: Event): void => {
      if ((e.target as HTMLElement | null)?.closest?.('[data-word-popover]')) return
      clear()
    }
    document.addEventListener('click', onClick)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', clear)
    return () => {
      document.removeEventListener('click', onClick)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', clear)
      clear()
    }
  }, [enabled, load])

  if (!pop) return null
  const vw = window.innerWidth
  const width = 220
  const left = Math.min(Math.max(8, pop.rect.left + pop.rect.width / 2 - width / 2), vw - width - 8)
  const below = pop.rect.bottom + 8 + 60 < window.innerHeight
  const style: React.CSSProperties = below
    ? { left, top: pop.rect.bottom + 6, maxWidth: width }
    : { left, bottom: window.innerHeight - pop.rect.top + 6, maxWidth: width }

  return createPortal(
    <div
      data-word-popover
      data-no-i18n
      data-testid="word-popover"
      role="dialog"
      className="fixed z-[200] min-w-[72px] rounded-lg border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-lg animate-in fade-in-0 zoom-in-95"
      style={style}
    >
      {pop.loading ? (
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{t('查询中…')}</span>
      ) : pop.error ? (
        <span className="flex flex-col gap-1 text-xs text-destructive">
          <span className="break-words">{pop.error}</span>
          <button type="button" className="inline-flex items-center gap-1 self-start underline underline-offset-2" onClick={() => load({ ...pop, seq: ++seqRef.current })}>
            <RotateCcw className="size-3" />{t('重试')}
          </button>
        </span>
      ) : (
        <span className="break-words font-medium">{pop.meaning}</span>
      )}
    </div>,
    document.body,
  )
}
