/** 主界面截图序列（宿主渲染与设备 CDP 共用）：每步是一段页面内 JS，执行后等待再截图 */
export const screens = (ids) => [
  ['01-list', `document.querySelector('[data-testid="pm-nav-conversations"]')?.click(); true`],
  ['02-chat', `window.__promaOpenRoute && window.__promaOpenRoute('session:${ids.conv}'); true`],
  ['03-agent-tools', `window.__promaOpenRoute && window.__promaOpenRoute('session:${ids.session}'); true`],
  ['04-workspace-panel', `document.querySelector('[aria-label^="打开工作区面板"]')?.click(); true`],
  ['05-planning', `(async () => { const w = (ms) => new Promise((r) => setTimeout(r, ms)); document.querySelector('[aria-label="关闭工作区面板"]')?.click(); await w(800); document.querySelector('[aria-label="返回会话列表"]')?.click(); await w(1500); document.querySelector('[data-testid="pm-nav-planning"]')?.click(); return true })()`],
  ['06-skills', `document.querySelector('[data-testid="pm-nav-agent-skills"]')?.click(); true`],
  ['07-settings', `document.querySelector('[data-testid="pm-nav-settings"]')?.click(); true`],
]
export const probe = `(() => { const w = innerWidth; const off = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > w + 2 || r.left < -2) && getComputedStyle(e).position !== 'fixed' }).slice(0, 8).map((e) => (e.tagName + '.' + String(e.className).slice(0, 60))); return { title: document.querySelector('[data-testid="pm-title"]')?.getAttribute('data-title') || '', overflowX: document.documentElement.scrollWidth > w + 1, offscreen: off, dark: document.documentElement.classList.contains('dark') } })()`
