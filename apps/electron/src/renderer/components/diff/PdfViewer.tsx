/**
 * PdfViewer — 手机优先的 PDF 阅读器（pdf.js 直接在界面里渲染，不再依赖主进程生成的 iframe 页面）
 *
 * - 竖向连续滚动；按需渲染（只画视口附近的页，离开较远的页释放画布），大文件不卡
 * - 双指缩放（手势中用 CSS 缩放跟手，松手后按新尺寸重绘）、双击放大 / 还原、− / + 按钮
 * - 页码指示（当前页 / 总页数），点击可输入页码跳转
 * - 加密 PDF 可输入密码；错误给出准确原因（只有真的超过上限才说太大）
 */
import * as React from 'react'
import { FileWarning, Loader2, Lock, Minus, Plus } from 'lucide-react'
import {
  classifyPdfError, clampZoom, isPdfTooLarge, outputScaleFor, pageAtOffset, parsePageInput, pdfTooLargeMessage,
  PdfFetchError, PDF_MAX_BYTES, type PdfFailure,
} from './pdf-errors'

/* eslint-disable @typescript-eslint/no-explicit-any */
type PdfJs = any
type PdfDoc = any

let pdfJsPromise: Promise<PdfJs> | null = null
function loadPdfJs(): Promise<PdfJs> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      const lib: PdfJs = await import('pdfjs-dist/legacy/build/pdf.min.mjs' as string)
      const worker: { default: string } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url' as string)
      lib.GlobalWorkerOptions.workerSrc = worker.default
      return lib
    })().catch((e) => { pdfJsPromise = null; throw e })
  }
  return pdfJsPromise
}

async function fetchPdfBytes(url: string, onProgress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<Uint8Array> {
  let res: Response
  try { res = await fetch(url, { signal }) } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e
    throw new PdfFetchError(`读取文件失败：${(e as Error)?.message || '本机服务没有响应'}`)
  }
  if (!res.ok) throw new PdfFetchError(`读取文件失败（HTTP ${res.status}）`, res.status)
  const total = Number(res.headers.get('content-length')) || 0
  if (isPdfTooLarge(total)) throw new PdfFetchError(pdfTooLargeMessage(total))
  if (!res.body) return new Uint8Array(await res.arrayBuffer())
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.length
    if (loaded > PDF_MAX_BYTES) { void reader.cancel(); throw new PdfFetchError(pdfTooLargeMessage(loaded)) }
    onProgress(loaded, total)
  }
  const out = new Uint8Array(loaded)
  let off = 0
  for (const c of chunks) { out.set(c, off); off += c.length }
  return out
}

const PAD = 8
const GAP = 10

interface PageSize { w: number; h: number }

export function PdfViewer({ url, fileName }: { url: string; fileName: string }): React.ReactElement {
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const contentRef = React.useRef<HTMLDivElement>(null)
  const [status, setStatus] = React.useState<'loading' | 'ready' | 'error' | 'password'>('loading')
  const [progress, setProgress] = React.useState<{ loaded: number; total: number } | null>(null)
  const [failure, setFailure] = React.useState<PdfFailure | null>(null)
  const [doc, setDoc] = React.useState<PdfDoc>(null)
  const [sizes, setSizes] = React.useState<PageSize[]>([])
  const [zoom, setZoom] = React.useState(1)
  const [containerW, setContainerW] = React.useState(0)
  const [current, setCurrent] = React.useState(1)
  const [showIndicator, setShowIndicator] = React.useState(true)
  const [jumping, setJumping] = React.useState(false)
  const [jumpValue, setJumpValue] = React.useState('')
  const [password, setPassword] = React.useState('')
  const [attempt, setAttempt] = React.useState(0)
  const bytesRef = React.useRef<{ url: string; data: Uint8Array } | null>(null)
  const pwRef = React.useRef<string | undefined>(undefined)
  const pendingScrollRef = React.useRef<{ left: number; top: number } | null>(null)

  const numPages: number = doc?.numPages ?? 0

  // ===== 加载 =====
  React.useEffect(() => {
    const abort = new AbortController()
    let loadingTask: any = null
    let cancelled = false
    let docRef: PdfDoc = null
    setStatus('loading'); setFailure(null); setDoc(null); setSizes([]); setProgress(null)
    ;(async () => {
      try {
        const lib = await loadPdfJs()
        if (bytesRef.current?.url !== url) {
          pwRef.current = undefined
          const data = await fetchPdfBytes(url, (loaded, total) => { if (!cancelled) setProgress({ loaded, total }) }, abort.signal)
          bytesRef.current = { url, data }
        }
        if (cancelled) return
        const base = new URL('./pdfjs/', document.baseURI).href
        loadingTask = lib.getDocument({
          data: bytesRef.current.data.slice(), // pdf.js 会转移（detach）传入的缓冲区，输密码重试要用副本
          cMapUrl: `${base}cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}standard_fonts/`,
          isEvalSupported: false, password: pwRef.current,
        })
        const pdf: PdfDoc = await loadingTask.promise
        if (cancelled) { void pdf.destroy(); return }
        docRef = pdf
        const first = await pdf.getPage(1)
        const vp = first.getViewport({ scale: 1 })
        if (cancelled) return
        setSizes(Array.from({ length: pdf.numPages }, () => ({ w: vp.width, h: vp.height })))
        setDoc(pdf); setStatus('ready')
        // 后台补全每页的真实尺寸（页面大小可能不一致），分批进行避免占满主线程
        void (async () => {
          const out: PageSize[] = Array.from({ length: pdf.numPages }, () => ({ w: vp.width, h: vp.height }))
          for (let i = 2; i <= pdf.numPages && !cancelled; i++) {
            try { const p = await pdf.getPage(i); const v = p.getViewport({ scale: 1 }); out[i - 1] = { w: v.width, h: v.height } } catch { /* 单页读不出来时沿用首页尺寸 */ }
            if (i % 25 === 0 || i === pdf.numPages) { if (!cancelled) setSizes(out.slice()); await new Promise((r) => setTimeout(r, 0)) }
          }
        })()
      } catch (e) {
        if (cancelled || (e as Error)?.name === 'AbortError') return
        const f = classifyPdfError(e)
        setFailure(f); setStatus(f.kind === 'password' ? 'password' : 'error')
      }
    })()
    return () => {
      cancelled = true; abort.abort()
      try { loadingTask?.destroy?.() } catch { /* 忽略 */ }
      try { void docRef?.destroy?.() } catch { /* 忽略 */ }
    }
  }, [url, attempt])

  React.useEffect(() => { pwRef.current = undefined; setZoom(1); setPassword('') }, [url])

  // ===== 容器宽度 =====
  React.useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    setContainerW(el.clientWidth)
    const ro = new ResizeObserver(() => setContainerW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [status])

  const fitW = Math.max(120, containerW - PAD * 2)
  const cssSize = React.useCallback((i: number): { w: number; h: number } => {
    const s = sizes[i] ?? sizes[0] ?? { w: 595, h: 842 }
    const w = fitW * zoom
    return { w, h: (w * s.h) / s.w }
  }, [sizes, fitW, zoom])

  // 缩放后保持手势中心不动
  React.useLayoutEffect(() => {
    const p = pendingScrollRef.current
    const el = scrollRef.current
    if (p && el) { el.scrollLeft = p.left; el.scrollTop = p.top; pendingScrollRef.current = null }
  }, [zoom])

  // ===== 当前页 / 页码指示 =====
  const hideTimer = React.useRef<number | undefined>(undefined)
  const poke = React.useCallback(() => {
    setShowIndicator(true)
    window.clearTimeout(hideTimer.current)
    hideTimer.current = window.setTimeout(() => setShowIndicator(false), 2200)
  }, [])
  React.useEffect(() => { poke(); return () => window.clearTimeout(hideTimer.current) }, [poke])

  const rafRef = React.useRef(0)
  const updateCurrent = React.useCallback(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || numPages === 0) return
    const wrappers = content.querySelectorAll<HTMLElement>('[data-pdf-page]')
    const pages = Array.from(wrappers, (w) => [w.offsetTop, w.offsetHeight] as const)
    setCurrent(pageAtOffset(pages, el.scrollTop + el.clientHeight / 2))
  }, [numPages])
  const onScroll = (): void => {
    poke()
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; updateCurrent() })
  }
  React.useEffect(() => { updateCurrent() }, [updateCurrent, sizes, zoom, containerW])

  const goTo = React.useCallback((page: number) => {
    const el = scrollRef.current
    const target = contentRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${page}"]`)
    if (el && target) el.scrollTo({ top: target.offsetTop - PAD, behavior: 'auto' })
    setCurrent(page); poke()
  }, [poke])

  // ===== 手势：双指缩放 + 双击 =====
  React.useEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content || status !== 'ready') return
    let startDist = 0; let startZoom = 1; let scale = 1
    let origin = { x: 0, y: 0 } // 手势中心（内容坐标）
    let center = { x: 0, y: 0 } // 手势中心（视口坐标）
    let lastTap = 0; let lastTapPos = { x: 0, y: 0 }
    const dist = (t: TouchList): number => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY)
    const rect = (): DOMRect => el.getBoundingClientRect()
    const commit = (newZoom: number, cx: number, cy: number, ox: number, oy: number): void => {
      const ratio = newZoom / zoomRef.current
      pendingScrollRef.current = { left: ox * ratio - cx, top: oy * ratio - cy }
      setZoom(newZoom)
    }
    const onStart = (e: TouchEvent): void => {
      if (e.touches.length === 2) {
        startDist = dist(e.touches); startZoom = zoomRef.current; scale = 1
        const r = rect()
        center = { x: (e.touches[0]!.clientX + e.touches[1]!.clientX) / 2 - r.left, y: (e.touches[0]!.clientY + e.touches[1]!.clientY) / 2 - r.top }
        origin = { x: el.scrollLeft + center.x, y: el.scrollTop + center.y }
        content.style.transformOrigin = `${origin.x}px ${origin.y}px`
      } else if (e.touches.length === 1) {
        const t = e.touches[0]!
        const now = Date.now()
        const r = rect()
        const pos = { x: t.clientX - r.left, y: t.clientY - r.top }
        if (now - lastTap < 300 && Math.hypot(pos.x - lastTapPos.x, pos.y - lastTapPos.y) < 30) {
          const target = zoomRef.current > 1.05 ? 1 : 2
          commit(target, pos.x, pos.y, el.scrollLeft + pos.x, el.scrollTop + pos.y)
          lastTap = 0
        } else { lastTap = now; lastTapPos = pos }
      }
    }
    const onMove = (e: TouchEvent): void => {
      if (e.touches.length !== 2 || startDist === 0) return
      e.preventDefault()
      scale = clampZoom(startZoom * (dist(e.touches) / startDist)) / startZoom
      content.style.transform = `scale(${scale})`
    }
    const onEnd = (e: TouchEvent): void => {
      if (startDist !== 0 && e.touches.length < 2) {
        const newZoom = clampZoom(startZoom * scale)
        content.style.transform = ''
        content.style.transformOrigin = ''
        startDist = 0
        if (Math.abs(newZoom - startZoom) > 0.01) commit(newZoom, center.x, center.y, origin.x, origin.y)
      }
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onEnd, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart); el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd); el.removeEventListener('touchcancel', onEnd)
    }
  }, [status])
  const zoomRef = React.useRef(zoom)
  zoomRef.current = zoom

  const stepZoom = (factor: number): void => {
    const el = scrollRef.current
    if (!el) return
    const next = clampZoom(zoom * factor)
    if (next === zoom) return
    const cx = el.clientWidth / 2; const cy = el.clientHeight / 2
    const ratio = next / zoom
    pendingScrollRef.current = { left: (el.scrollLeft + cx) * ratio - cx, top: (el.scrollTop + cy) * ratio - cy }
    setZoom(next)
  }

  // ===== 渲染 =====
  if (status === 'loading') {
    const pct = progress && progress.total > 0 ? Math.min(99, Math.round((progress.loaded / progress.total) * 100)) : null
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground" data-testid="pm-pdf-loading">
        <Loader2 className="size-5 animate-spin" />
        <div>正在加载 PDF{pct !== null ? ` ${pct}%` : '…'}</div>
      </div>
    )
  }
  if (status === 'password' && failure?.kind === 'password') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center" data-testid="pm-pdf-password">
        <Lock className="size-6 text-muted-foreground" />
        <div className="text-sm">{failure.incorrect ? '密码不对，请重试' : '这个 PDF 已加密，请输入密码'}</div>
        <form className="flex w-full max-w-[280px] items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (!password) return; pwRef.current = password; setAttempt((a) => a + 1) }}>
          <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="PDF 密码" className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-sm" />
          <button type="submit" className="h-9 shrink-0 rounded-md bg-primary px-3 text-sm text-primary-foreground">打开</button>
        </form>
      </div>
    )
  }
  if (status === 'error' && failure?.kind === 'error') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center" data-testid="pm-pdf-error">
        <FileWarning className="size-6 text-amber-500" />
        <div className="max-w-[300px] text-sm leading-relaxed">{failure.message}</div>
        <div className="text-xs text-muted-foreground">{fileName}</div>
        <button type="button" className="rounded-md border border-border px-3 py-1.5 text-xs" onClick={() => { bytesRef.current = null; setAttempt((a) => a + 1) }}>重试</button>
      </div>
    )
  }

  return (
    <div className="relative h-full" data-testid="pm-pdf">
      <div ref={scrollRef} onScroll={onScroll} className="h-full overflow-auto overscroll-contain" style={{ touchAction: 'pan-x pan-y', WebkitOverflowScrolling: 'touch' }}>
        <div ref={contentRef} className="mx-auto flex flex-col" style={{ width: fitW * zoom + PAD * 2, padding: PAD, gap: GAP }}>
          {Array.from({ length: numPages }, (_, i) => (
            <PdfPage key={i} doc={doc} index={i} size={cssSize(i)} scrollRoot={scrollRef} />
          ))}
        </div>
      </div>

      {/* 缩放按钮 */}
      <div className="absolute right-2 top-2 z-10 flex items-center gap-0.5 rounded-lg border border-border/40 bg-background/85 p-0.5 shadow-sm backdrop-blur-sm">
        <button type="button" aria-label="缩小" data-testid="pm-pdf-zoom-out" className="flex size-8 items-center justify-center rounded text-muted-foreground active:bg-muted" onClick={() => stepZoom(1 / 1.25)}><Minus className="size-4" /></button>
        <span className="min-w-[38px] text-center font-mono text-[11px] text-muted-foreground" data-testid="pm-pdf-zoom">{Math.round(zoom * 100)}%</span>
        <button type="button" aria-label="放大" data-testid="pm-pdf-zoom-in" className="flex size-8 items-center justify-center rounded text-muted-foreground active:bg-muted" onClick={() => stepZoom(1.25)}><Plus className="size-4" /></button>
      </div>

      {/* 页码指示 / 跳转 */}
      <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center">
        {jumping ? (
          <form className="pointer-events-auto flex items-center gap-2 rounded-full border border-border/50 bg-background/95 px-3 py-1.5 shadow-md"
            onSubmit={(e) => { e.preventDefault(); const p = parsePageInput(jumpValue, numPages); if (p) goTo(p); setJumping(false) }}>
            <span className="text-xs text-muted-foreground">跳到第</span>
            <input autoFocus inputMode="numeric" pattern="[0-9]*" value={jumpValue} onChange={(e) => setJumpValue(e.target.value)} onBlur={() => setJumping(false)} data-testid="pm-pdf-jump-input"
              className="h-7 w-14 rounded border border-border bg-background px-2 text-center text-sm" />
            <span className="text-xs text-muted-foreground">/ {numPages} 页</span>
            <button type="submit" onMouseDown={(e) => e.preventDefault()} className="rounded-full bg-primary px-2.5 py-1 text-xs text-primary-foreground" data-testid="pm-pdf-jump-go">前往</button>
          </form>
        ) : (
          <button type="button" data-testid="pm-pdf-indicator" aria-label={`第 ${current} 页，共 ${numPages} 页，点按跳转`}
            className={`pointer-events-auto rounded-full bg-black/60 px-3 py-1 text-xs tabular-nums text-white shadow transition-opacity duration-300 ${showIndicator ? 'opacity-100' : 'opacity-0'}`}
            onClick={() => { setJumpValue(String(current)); setJumping(true) }}>
            {current} / {numPages}
          </button>
        )}
      </div>
    </div>
  )
}

/** 单页：进入视口附近才渲染，离开较远释放画布 */
const PdfPage = React.memo(function PdfPage({ doc, index, size, scrollRoot }: { doc: PdfDoc; index: number; size: { w: number; h: number }; scrollRoot: React.RefObject<HTMLDivElement | null> }): React.ReactElement {
  const wrapRef = React.useRef<HTMLDivElement>(null)
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  const [near, setNear] = React.useState(index < 2)
  const [state, setState] = React.useState<'idle' | 'rendering' | 'done' | 'failed'>('idle')

  React.useEffect(() => {
    const el = wrapRef.current
    if (!el || !scrollRoot.current) return
    const io = new IntersectionObserver((entries) => { for (const e of entries) setNear(e.isIntersecting) }, { root: scrollRoot.current, rootMargin: '120% 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [scrollRoot])

  const wRound = Math.round(size.w); const hRound = Math.round(size.h)
  React.useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (!near) { canvas.width = 0; canvas.height = 0; setState('idle'); return }
    let cancelled = false
    let task: any = null
    setState('rendering')
    const timer = window.setTimeout(async () => {
      try {
        const page = await doc.getPage(index + 1)
        if (cancelled) return
        const base = page.getViewport({ scale: 1 })
        const out = outputScaleFor(wRound, hRound, window.devicePixelRatio || 1)
        const viewport = page.getViewport({ scale: (wRound / base.width) * out })
        canvas.width = Math.floor(viewport.width); canvas.height = Math.floor(viewport.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('canvas unavailable')
        task = page.render({ canvasContext: ctx, viewport })
        await task.promise
        if (!cancelled) setState('done')
      } catch (e) {
        if (cancelled || (e as Error)?.name === 'RenderingCancelledException') return
        console.warn('[PdfViewer] 渲染第', index + 1, '页失败:', e)
        setState('failed')
      }
    }, 30) // 轻微延迟：快速滑动时跳过经过的页
    return () => { cancelled = true; window.clearTimeout(timer); try { task?.cancel?.() } catch { /* 忽略 */ } }
  }, [near, doc, index, wRound, hRound])

  return (
    <div ref={wrapRef} data-pdf-page={index + 1} data-rendered={state === 'done' ? '1' : '0'} data-testid="pm-pdf-page"
      className="relative mx-auto shrink-0 overflow-hidden rounded-sm bg-white shadow-[0_1px_6px_rgba(0,0,0,0.25)]" style={{ width: wRound, height: hRound }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      {state !== 'done' && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-neutral-400">
          {state === 'failed' ? '这一页无法显示' : <Loader2 className="size-4 animate-spin" />}
        </div>
      )}
    </div>
  )
})
