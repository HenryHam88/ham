export function detectIsWindows(): boolean {
  const platform =
    typeof navigator !== 'undefined' &&
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
  if (typeof platform === 'string' && platform.toLowerCase().includes('win')) {
    return true
  }
  return typeof navigator !== 'undefined' && /win/i.test(navigator.platform || '')
}

export function detectIsMac(): boolean {
  const platform =
    typeof navigator !== 'undefined' &&
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
  if (typeof platform === 'string' && platform.toLowerCase().includes('mac')) {
    return true
  }
  return typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || '')
}

/** Proma 安卓本地版（Kotlin 宿主向界面 WebView 注入 window.PromaAndroid） */
export function detectIsAndroidLocal(): boolean {
  return typeof window !== 'undefined' && !!(window as unknown as { PromaAndroid?: unknown }).PromaAndroid
}

/** 触屏为主的设备（手机 / 平板）：用于显示终端快捷键栏等触屏专用控件 */
export function detectIsTouchPrimary(): boolean {
  if (detectIsAndroidLocal()) return true
  try { return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches } catch { return false }
}
