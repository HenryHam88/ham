/**
 * 移动端返回键处理栈：页面内的二级导航（如设置详情 → 设置列表）注册处理函数，
 * 系统返回键 / 返回手势先交给栈顶处理，返回 true 表示已处理。
 * 处理函数挂在 window 上，桌面版渲染代码可在不引用移动端模块的情况下注册（见 lib/mobile-back.ts）。
 */
type Handler = () => boolean
export function runMobileBackHandlers(): boolean {
  const stack = (window as unknown as { __promaBackHandlers?: Handler[] }).__promaBackHandlers ?? []
  for (let i = stack.length - 1; i >= 0; i--) {
    try { if (stack[i]!()) return true } catch { /* 忽略单个处理函数错误 */ }
  }
  return false
}
