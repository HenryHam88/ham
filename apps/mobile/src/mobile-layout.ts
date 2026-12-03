/**
 * 小屏布局辅助：
 * - 标记窄屏（pm-narrow）、软键盘弹出（pm-keyboard）、可见高度（--pm-vh）
 * - 安全区：安卓宿主注入真实系统栏 / 挖孔 / 手势条 / 输入法尺寸（CSS px），写入 --pm-inset-*，
 *   与 env(safe-area-inset-*) 取较大值使用（旧 WebView 的 env() 可能恒为 0）
 * - 状态栏 / 导航栏颜色与当前主题背景同步（深色主题用浅色图标）
 */
interface HostInsets { top?: number; bottom?: number; left?: number; right?: number; ime?: number; imeVisible?: boolean }
interface HostBridge { getInsets?: () => string; setSystemBars?: (bg: string, dark: boolean) => void }

function bridge(): HostBridge | undefined {
  return (window as unknown as { PromaAndroid?: HostBridge }).PromaAndroid
}

/** 宿主上报的软键盘状态；null 表示宿主未上报（用视口高度推断） */
let hostIme: boolean | null = null

/** 当前是否显示屏幕软键盘（供输入框决定 Enter 是换行还是发送） */
export function isSoftKeyboardVisible(): boolean {
  return document.documentElement.classList.contains('pm-keyboard')
}

function applyInsets(i: HostInsets): void {
  const s = document.documentElement.style
  for (const k of ['top', 'bottom', 'left', 'right'] as const) s.setProperty(`--pm-inset-${k}`, `${Math.max(0, Math.round(i[k] ?? 0))}px`)
  s.setProperty('--pm-ime', `${Math.max(0, Math.round(i.ime ?? 0))}px`)
  if (typeof i.imeVisible === 'boolean') {
    hostIme = i.imeVisible
    document.documentElement.classList.toggle('pm-keyboard', i.imeVisible)
  }
}

function toHex(color: string): string | null {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/)
  if (!m) return null
  return '#' + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('')
}

let lastBars = ''
function syncSystemBars(): void {
  const b = bridge()
  const html = document.documentElement
  const dark = html.classList.contains('dark')
  // 外壳背景（bg-background）；读不到时退回 body
  const el = document.querySelector('.pm-mobile-shell') ?? document.body
  const bg = toHex(getComputedStyle(el).backgroundColor) ?? (dark ? '#101412' : '#faf9f7')
  const key = bg + dark
  if (key === lastBars) return
  lastBars = key
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg)
  try { b?.setSystemBars?.(bg, dark) } catch { /* 网页环境 */ }
}

export function installMobileLayout(): void {
  const html = document.documentElement
  let maxH = window.innerHeight
  let lastW = window.innerWidth
  const update = (): void => {
    html.classList.toggle('pm-narrow', window.innerWidth < 768)
    html.classList.toggle('pm-touch', window.matchMedia?.('(pointer: coarse)').matches ?? false)
    // 旋转屏幕 / 分屏改变宽度时重置基准高度
    if (window.innerWidth !== lastW) { lastW = window.innerWidth; maxH = window.innerHeight }
    maxH = Math.max(maxH, window.innerHeight)
    const vv = window.visualViewport
    const h = vv ? vv.height : window.innerHeight
    if (hostIme === null) {
      // 宿主未上报时推断：adjustResize 会缩小 innerHeight，网页浏览器会缩小 visualViewport
      const kb = maxH - h > 150 || (vv ? window.innerHeight - vv.height > 120 : false)
      html.classList.toggle('pm-keyboard', kb)
    }
    html.style.setProperty('--pm-vh', `${h}px`)
  }
  update()
  window.addEventListener('resize', update)
  window.visualViewport?.addEventListener('resize', update)

  ;(window as unknown as { __promaSetInsets?: (i: HostInsets) => void }).__promaSetInsets = (i) => { applyInsets(i); update() }
  try { const raw = bridge()?.getInsets?.(); if (raw) applyInsets(JSON.parse(raw) as HostInsets) } catch { /* 旧宿主没有 getInsets */ }

  // 主题切换（html 的 class 变化）后同步系统栏颜色
  syncSystemBars()
  new MutationObserver(() => requestAnimationFrame(syncSystemBars)).observe(html, { attributes: true, attributeFilter: ['class', 'style'] })
  setTimeout(syncSystemBars, 1500)
}
