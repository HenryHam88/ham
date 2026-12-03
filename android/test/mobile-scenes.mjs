/** mobile-shots.mjs 的场景序列：[名称, 页面内 JS, 等待毫秒] */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const nav = (k) => `document.querySelector('[data-testid="pm-nav-${k}"]')?.click()`
export const scenes = (ids) => [
  ['01-list', `${nav('conversations')}; true`],
  ['02-chat', `window.__promaOpenRoute('session:${ids.conv}'); true`, 2500],
  ['03-agent', `window.__promaOpenRoute('session:${ids.session}'); true`, 2500],
  ['05-planning', `(async () => { ${w} window.__promaMobileBack?.(); await w(600); ${nav('planning')}; return true })()`],
  ['06-skills', `${nav('agent-skills')}; true`],
  ['07-settings', `${nav('settings')}; true`],
]
