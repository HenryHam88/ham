/**
 * 按视口宽度选择外壳：
 *  < 600dp   手机：列表 / 详情两级 + 底部导航，右侧工作区面板改为全屏页
 *  600–1023  平板：左侧会话栏常驻 + 详情，右侧工作区面板改为覆盖层
 *  ≥ 1024    桌面原版 AppShell
 */
import * as React from 'react'
import { AppShell as DesktopAppShell } from '../../../electron/src/renderer/components/app-shell/AppShell.tsx'
import { MobileAppShell } from './MobileAppShell'

function useViewportWidth(): number {
  const [w, setW] = React.useState(() => window.innerWidth)
  React.useEffect(() => {
    const on = (): void => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

export function AppShell(): React.ReactElement {
  const w = useViewportWidth()
  if (w >= 1024) return <DesktopAppShell />
  return <MobileAppShell layout={w < 768 ? 'phone' : 'tablet'} />
}
