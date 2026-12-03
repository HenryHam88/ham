/**
 * 手机侧滑抽屉（Gemini 式）：会话页为主视图，☰ 或左边缘右滑拉出侧栏，跟手移动；
 * 点遮罩、向左滑或返回键关闭。动画只用 transform / opacity，尊重「减少动态效果」。
 *
 * 手势：
 *  - 关闭状态：从屏幕左边缘 EDGE px 内，或从 [data-drawer-handle]（☰ 按钮）开始的水平拖动 → 跟手拉出
 *    （安卓全面屏手势的「返回」由系统在更窄的边缘区域处理，☰ 区域拖动不受影响）
 *  - 打开状态：在抽屉或遮罩上的向左拖动 → 跟手收回
 *  - 松手：位置过半或速度超过阈值则完成，否则回弹
 */
import * as React from 'react'

const EDGE = 20
const SLOP = 8
const VELOCITY = 0.35 // px/ms

export function MobileDrawer({ open, onOpenChange, children }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
}): React.ReactElement {
  const [vw, setVw] = React.useState(() => window.innerWidth)
  React.useEffect(() => { const on = (): void => setVw(window.innerWidth); window.addEventListener('resize', on); return () => window.removeEventListener('resize', on) }, [])
  const width = Math.min(360, Math.round(vw * 0.84))
  const panelRef = React.useRef<HTMLDivElement>(null)
  const scrimRef = React.useRef<HTMLDivElement>(null)
  const rootRef = React.useRef<HTMLDivElement>(null)
  const openRef = React.useRef(open)
  openRef.current = open
  const [dragging, setDragging] = React.useState(false)
  const reduce = React.useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, [])

  const apply = React.useCallback((p: number, animate: boolean) => {
    const panel = panelRef.current, scrim = scrimRef.current, root = rootRef.current
    if (!panel || !scrim || !root) return
    const t = animate && !reduce ? 'transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 260ms ease' : 'none'
    panel.style.transition = t; scrim.style.transition = t
    panel.style.transform = `translate3d(${(p - 1) * width}px, 0, 0)`
    scrim.style.opacity = String(p * 0.45)
    root.style.visibility = p > 0 || animate ? 'visible' : 'hidden'
  }, [width, reduce])

  // 打开 / 关闭状态变化 → 动画到位；关闭动画结束后隐藏（不可点、不可聚焦）
  React.useEffect(() => {
    if (dragging) return
    apply(open ? 1 : 0, true)
    if (!open) {
      const id = window.setTimeout(() => { if (!openRef.current && rootRef.current) rootRef.current.style.visibility = 'hidden' }, reduce ? 0 : 280)
      return () => window.clearTimeout(id)
    }
    return undefined
  }, [open, dragging, apply, reduce])

  React.useEffect(() => {
    let start: { x: number; y: number; t: number; fromOpen: boolean } | null = null
    let active = false
    let last = { x: 0, t: 0 }, vx = 0, p = 0
    const onStart = (e: TouchEvent): void => {
      if (e.touches.length !== 1) { start = null; return }
      const t = e.touches[0]!
      const target = e.target as Element | null
      const isOpen = openRef.current
      if (!isOpen) {
        const fromHandle = !!target?.closest?.('[data-drawer-handle]')
        if (t.clientX > EDGE && !fromHandle) { start = null; return }
      } else if (!target?.closest?.('[data-drawer-surface]')) { start = null; return }
      start = { x: t.clientX, y: t.clientY, t: performance.now(), fromOpen: isOpen }
      active = false; last = { x: t.clientX, t: start.t }; vx = 0
    }
    const onMove = (e: TouchEvent): void => {
      if (!start) return
      const t = e.touches[0]!
      const dx = t.clientX - start.x, dy = t.clientY - start.y
      if (!active) {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return
        if (Math.abs(dy) > Math.abs(dx) || (start.fromOpen ? dx > 0 : dx < 0)) { start = null; return }
        active = true; setDragging(true)
      }
      e.preventDefault()
      const now = performance.now()
      if (now > last.t) { vx = 0.7 * vx + 0.3 * ((t.clientX - last.x) / (now - last.t)); last = { x: t.clientX, t: now } }
      p = start.fromOpen ? 1 + Math.min(0, dx) / width : Math.max(0, Math.min(dx, width)) / width
      p = Math.max(0, Math.min(1, p))
      apply(p, false)
    }
    const onEnd = (): void => {
      if (!start) return
      const wasActive = active, fromOpen = start.fromOpen
      start = null; active = false
      if (!wasActive) return
      const next = fromOpen ? !(vx < -VELOCITY || p < 0.6) : (vx > VELOCITY || p > 0.4)
      setDragging(false)
      apply(next ? 1 : 0, true)
      if (next !== openRef.current) onOpenChange(next)
      // ☰ 上拖动结束后不要再触发一次点击
      if (!fromOpen) { const kill = (ev: Event): void => { ev.stopPropagation(); ev.preventDefault() }; window.addEventListener('click', kill, { capture: true, once: true }); window.setTimeout(() => window.removeEventListener('click', kill, { capture: true }), 350) }
    }
    window.addEventListener('touchstart', onStart, { passive: true })
    window.addEventListener('touchmove', onMove, { passive: false })
    window.addEventListener('touchend', onEnd)
    window.addEventListener('touchcancel', onEnd)
    return () => {
      window.removeEventListener('touchstart', onStart)
      window.removeEventListener('touchmove', onMove)
      window.removeEventListener('touchend', onEnd)
      window.removeEventListener('touchcancel', onEnd)
    }
  }, [apply, width, onOpenChange])

  return (
    <div ref={rootRef} className="pm-drawer-root fixed inset-0 z-[90]" style={{ visibility: open ? 'visible' : 'hidden' }} aria-hidden={!open}>
      <div ref={scrimRef} data-drawer-surface className="absolute inset-0 bg-black" style={{ opacity: open ? 0.45 : 0 }} onClick={() => onOpenChange(false)} />
      <div ref={panelRef} data-drawer-surface data-testid="pm-drawer" role="dialog" aria-label="侧栏"
        className="pm-drawer absolute inset-y-0 left-0 bg-background shadow-2xl will-change-transform"
        style={{ width, transform: `translate3d(${open ? 0 : -width}px, 0, 0)` }}>
        {children}
      </div>
    </div>
  )
}

/** 供截图 / 测试：把抽屉停在拖动中途 */
export function setDrawerProgressForTest(p: number): void {
  const panel = document.querySelector<HTMLElement>('[data-testid="pm-drawer"]')
  const root = document.querySelector<HTMLElement>('.pm-drawer-root')
  const scrim = root?.firstElementChild as HTMLElement | null
  if (!panel || !root || !scrim) return
  const w = panel.getBoundingClientRect().width
  root.style.visibility = 'visible'; panel.style.transition = 'none'; scrim.style.transition = 'none'
  panel.style.transform = `translate3d(${(p - 1) * w}px, 0, 0)`; scrim.style.opacity = String(p * 0.45)
}
