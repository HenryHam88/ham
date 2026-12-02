/**
 * 安卓 App（Capacitor）原生能力；在浏览器中自动退化为网页实现。
 * - 返回键：先关浮层 → 关弹窗/菜单 → 关侧边栏 → 双击退出
 * - 通知：用本地通知替代 WebView 中不存在的 window.Notification
 * - 外部链接/下载：交给系统浏览器（Chrome 负责下载文件）
 * - 状态栏、键盘
 */
import { androidBridge, isNativeApp } from './settings'

type CapPlugins = {
  App: typeof import('@capacitor/app').App
  Browser: typeof import('@capacitor/browser').Browser
  LocalNotifications: typeof import('@capacitor/local-notifications').LocalNotifications
  StatusBar: typeof import('@capacitor/status-bar').StatusBar
}

let plugins: CapPlugins | null = null
async function cap(): Promise<CapPlugins | null> {
  if (!isNativeApp() || androidBridge()) return null
  if (plugins) return plugins
  const [{ App }, { Browser }, { LocalNotifications }, { StatusBar }] = await Promise.all([
    import('@capacitor/app'), import('@capacitor/browser'), import('@capacitor/local-notifications'), import('@capacitor/status-bar'),
  ])
  plugins = { App, Browser, LocalNotifications, StatusBar }
  return plugins
}

export async function openExternal(url: string): Promise<void> {
  const a = androidBridge()
  if (a) { a.openExternal(url); return }
  const p = await cap()
  if (p) { await p.Browser.open({ url }); return }
  window.open(url, '_blank', 'noopener')
}

let notifId = 1
export async function showLocalNotification(title: string, body: string): Promise<void> {
  const a = androidBridge()
  if (a) { a.notify(title, body); return }
  const p = await cap()
  if (p) {
    try {
      const perm = await p.LocalNotifications.checkPermissions()
      if (perm.display !== 'granted') await p.LocalNotifications.requestPermissions()
      await p.LocalNotifications.schedule({ notifications: [{ id: notifId++, title, body, smallIcon: 'ic_stat_notify' }] })
    } catch (e) { console.warn('[native] 本地通知失败', e) }
    return
  }
  const N = (window as unknown as { __PromaNativeNotification?: typeof Notification }).__PromaNativeNotification
  if (N && N.permission === 'granted') new N(title, { body })
}

/** WebView 没有 window.Notification；桌面版界面用它提示"任务完成"，这里桥接到本地通知 */
function installNotificationPolyfill(): void {
  const w = window as unknown as Record<string, unknown>
  if (typeof w.Notification === 'function' && !isNativeApp()) {
    w.__PromaNativeNotification = w.Notification
    return
  }
  class PromaNotification extends EventTarget {
    static permission: NotificationPermission = 'granted'
    static async requestPermission(): Promise<NotificationPermission> {
      const p = await cap()
      if (p) {
        const r = await p.LocalNotifications.requestPermissions()
        PromaNotification.permission = r.display === 'granted' ? 'granted' : 'denied'
      }
      return PromaNotification.permission
    }
    onclick: (() => void) | null = null
    onclose: (() => void) | null = null
    constructor(public title: string, public options: NotificationOptions = {}) {
      super()
      void showLocalNotification(title, options.body ?? '')
    }
    close(): void {}
  }
  w.Notification = PromaNotification
}

let lastBack = 0
export async function installNative(opts: { closeTopSheet: () => boolean; toast: (m: string) => void }): Promise<void> {
  installNotificationPolyfill()
  document.documentElement.classList.add(isNativeApp() ? 'pm-native' : 'pm-web')
  const bridge = androidBridge()
  if (bridge) {
    // 返回键：Kotlin 调用 window.__promaBack()，返回 true 表示界面已处理
    ;(window as unknown as { __promaBack: () => boolean }).__promaBack = () => {
      if (opts.closeTopSheet()) return true
      const open = document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"], [data-radix-popper-content-wrapper]')
      if (open) {
        const target = (document.activeElement as HTMLElement | null) ?? document.body
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }))
        return true
      }
      const handler = (window as unknown as { __promaMobileBack?: () => boolean }).__promaMobileBack
      return handler ? handler() : false
    }
    document.addEventListener('visibilitychange', () => bridge.setVisible?.(document.visibilityState === 'visible'))
    return
  }
  const p = await cap()
  if (!p) return
  try { await p.StatusBar.setOverlaysWebView({ overlay: false }) } catch { /* 部分机型不支持 */ }
  void p.LocalNotifications.requestPermissions().catch(() => {})
  await p.App.addListener('backButton', () => {
    if (opts.closeTopSheet()) return
    // Radix 弹窗/菜单/抽屉都响应 Escape
    const open = document.querySelector('[role="dialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"], [data-radix-popper-content-wrapper], .pm-drawer-open')
    if (open) {
      const target = (document.activeElement as HTMLElement | null) ?? document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }))
      document.documentElement.classList.remove('pm-drawer-open')
      return
    }
    if (document.documentElement.classList.contains('pm-sidebar-open')) {
      document.documentElement.classList.remove('pm-sidebar-open')
      return
    }
    const now = Date.now()
    if (now - lastBack < 2000) { void p.App.exitApp(); return }
    lastBack = now
    opts.toast('再按一次返回键退出')
  })
}
