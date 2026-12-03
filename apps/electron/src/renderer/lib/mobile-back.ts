/**
 * 移动端（安卓 / 手机浏览器）返回键：组件注册一个处理函数，返回 true 表示已处理（如设置详情 → 列表）。
 * 桌面版没有返回键，注册无副作用。由 apps/mobile 的外壳在系统返回时按栈顶优先调用。
 */
import * as React from 'react'

type Handler = () => boolean

function stack(): Handler[] {
  const w = window as unknown as { __promaBackHandlers?: Handler[] }
  if (!w.__promaBackHandlers) w.__promaBackHandlers = []
  return w.__promaBackHandlers
}

export function useMobileBackHandler(enabled: boolean, handler: Handler): void {
  const ref = React.useRef(handler)
  ref.current = handler
  React.useEffect(() => {
    if (!enabled) return
    const h: Handler = () => ref.current()
    stack().push(h)
    return () => { const s = stack(); const i = s.lastIndexOf(h); if (i >= 0) s.splice(i, 1) }
  }, [enabled])
}
