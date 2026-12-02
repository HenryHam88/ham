/** 小屏布局辅助：标记窄屏、软键盘弹出状态，供 mobile.css 使用 */
export function installMobileLayout(): void {
  const html = document.documentElement
  const update = (): void => {
    html.classList.toggle('pm-narrow', window.innerWidth < 768)
    const vv = window.visualViewport
    if (vv) {
      const kb = window.innerHeight - vv.height > 120
      html.classList.toggle('pm-keyboard', kb)
      html.style.setProperty('--pm-vh', `${vv.height}px`)
    }
  }
  update()
  window.addEventListener('resize', update)
  window.visualViewport?.addEventListener('resize', update)
}
