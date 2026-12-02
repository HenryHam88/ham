/**
 * 超时缩放：慢设备（安卓手机、模拟器）上子进程冷启动明显慢于桌面。
 * 由宿主设置 PROMA_TIMEOUT_SCALE（安卓真机 2、模拟器 8）；桌面未设置时为 1，行为不变。
 */
export function timeoutScale(): number {
  const n = Number(process.env.PROMA_TIMEOUT_SCALE)
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 20) : 1
}

export function scaleTimeout(ms: number): number {
  return Math.round(ms * timeoutScale())
}
