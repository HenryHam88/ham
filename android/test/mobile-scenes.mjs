/** mobile-shots.mjs 的场景序列：[名称, 页面内 JS, 等待毫秒] */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const nav = (k) => `document.querySelector('[data-testid="pm-nav-${k}"]')?.click()`
const backAll = `for (let i = 0; i < 6; i++) { if (!window.__promaMobileBack?.()) break; await w(250) }`
const click = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`
const clickText = (t) => `[...document.querySelectorAll('button,[role=tab]')].find((x) => x.textContent.trim() === ${JSON.stringify(t)})?.click()`
export const scenes = (ids) => [
  ['01-list', `(async () => { ${w} ${backAll}; ${nav('conversations')}; return true })()`, 1500],
  ['02-chat', `window.__promaOpenRoute('session:${ids.conv}'); true`, 2500],
  ['03-chat-keyboard', `(async () => { ${w} document.querySelector('.ProseMirror')?.focus(); document.documentElement.classList.add('pm-keyboard'); return true })()`, 1200],
  ['04-action-sheet-chat', `(async () => { ${w} document.documentElement.classList.remove('pm-keyboard'); document.activeElement?.blur(); ${click('[data-testid="pm-more"]')}; return true })()`, 1200],
  ['05-agent', `(async () => { ${w} ${backAll}; window.__promaOpenRoute('session:${ids.session}'); return true })()`, 2500],
  ['06-action-sheet-agent', `${click('[data-testid="pm-more"]')}; true`, 1200],
  ['07-workspace-panel', `(async () => { ${w} ${click('[data-testid="pm-action-panel"]')}; return true })()`, 2000],
  ['08-drawer', `(async () => { ${w} ${backAll}; ${nav('planning')}; await w(800); ${click('[aria-label="打开侧栏"]')}; return true })()`, 1500],
  ['09-planning', `(async () => { ${w} ${backAll}; ${nav('planning')}; return true })()`, 1500],
  ['10-planning-automation', `(async () => { ${w} ${clickText('定时任务')}; return true })()`, 1500],
  ['11-skills', `${nav('agent-skills')}; true`, 1800],
  ['12-memory', `(async () => { ${w} ${clickText('记忆')} ; [...document.querySelectorAll('[role=tab]')].find((x) => x.textContent.includes('记忆'))?.click(); return true })()`, 1800],
  ['13-settings', `(async () => { ${w} ${nav('settings')}; await w(400); ${click('[aria-label="返回设置列表"]')}; return true })()`, 1500],
  ['14-side-by-side', `(async () => { ${w} ${backAll}; ${nav('conversations')}; await w(300); window.__promaOpenRoute('session:${ids.conv}'); await w(1800); [...document.querySelectorAll('button')].find((b) => [...b.querySelectorAll('svg')].some((s) => /columns/i.test(s.getAttribute('class') || '')))?.click(); return true })()`, 2000],
]
