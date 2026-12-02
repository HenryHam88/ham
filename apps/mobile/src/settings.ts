/** 本机保存的连接设置（localStorage）。令牌仅保存在本设备。 */
export interface ConnectionSettings {
  serverUrl: string
  token: string
}

const KEY = 'proma-mobile-connection'
const CLIENT_ID_KEY = 'proma-mobile-client-id'

/** 安卓本地版：Kotlin 宿主注入的 JS 接口（ui/MainActivity.kt → PromaJsBridge） */
export interface PromaAndroidBridge {
  getConnection(): string
  openExternal(url: string): void
  notify(title: string, body: string): void
  exitApp(): void
  setSystemBars(background: string, dark: boolean): void
  haptic(kind: string): void
  setVisible?(visible: boolean): void
  restartCore(): void
  getInfo(): string
}

export function androidBridge(): PromaAndroidBridge | null {
  return (window as unknown as { PromaAndroid?: PromaAndroidBridge }).PromaAndroid ?? null
}

export function isAndroidLocal(): boolean { return !!androidBridge() }

export function isNativeApp(): boolean {
  if (androidBridge()) return true
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  return !!cap?.isNativePlatform?.()
}

export function loadConnection(): ConnectionSettings | null {
  const bridge = androidBridge()
  if (bridge) {
    try {
      const c = JSON.parse(bridge.getConnection()) as ConnectionSettings
      if (c.serverUrl && c.token) return c
    } catch { /* 宿主尚未就绪 */ }
    return null
  }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const v = JSON.parse(raw) as ConnectionSettings
    if (!v.serverUrl || !v.token) return null
    return v
  } catch {
    return null
  }
}

export function saveConnection(c: ConnectionSettings): void {
  localStorage.setItem(KEY, JSON.stringify({ serverUrl: normalizeServerUrl(c.serverUrl), token: c.token.trim() }))
}

export function clearConnection(): void {
  localStorage.removeItem(KEY)
}

export function normalizeServerUrl(input: string): string {
  let url = input.trim()
  if (!url) return url
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  return url.replace(/\/+$/, '')
}

export function getClientId(): string {
  let id = localStorage.getItem(CLIENT_ID_KEY)
  if (!id) {
    id = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^\w-]/g, '')
    localStorage.setItem(CLIENT_ID_KEY, id)
  }
  // 同一设备可能同时开多个标签页/内嵌页：每个标签页再带一个独立后缀，避免互相"顶掉"
  let tab = sessionStorage.getItem('proma-mobile-tab-id')
  if (!tab) {
    tab = Math.random().toString(36).slice(2, 8)
    sessionStorage.setItem('proma-mobile-tab-id', tab)
  }
  return `${id.slice(0, 40)}-${tab}`
}

/** 网页版从服务器本身打开时，默认服务器地址就是当前页面地址 */
export function defaultServerUrl(): string {
  if (isNativeApp()) return ''
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    if (location.hostname === 'localhost' && location.port === '5174') return 'http://127.0.0.1:8787'
    return location.origin
  }
  return ''
}
