import * as React from 'react'

/** 与移动外壳一致：视口 < 768 或 html.pm-narrow 时视为手机窄屏。 */
export function useIsNarrowUi(): boolean {
  const read = (): boolean => {
    if (typeof window === 'undefined') return false
    return document.documentElement.classList.contains('pm-narrow') || window.innerWidth < 768
  }
  const [narrow, setNarrow] = React.useState(read)
  React.useEffect(() => {
    const on = (): void => setNarrow(read())
    window.addEventListener('resize', on)
    const mo = new MutationObserver(on)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    on()
    return () => { window.removeEventListener('resize', on); mo.disconnect() }
  }, [])
  return narrow
}
