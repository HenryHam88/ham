/** v3 手机界面截图：抽屉、全宽会话、底部弹层（ids 来自 onboarding seed + seed-v3） */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const reset = `${w} for (let i = 0; i < 6; i++) { if (!window.__promaMobileBack?.()) break; await w(250) } document.documentElement.classList.remove('pm-keyboard');`
const click = (sel) => `document.querySelector(${JSON.stringify(sel)})?.click()`
export const scenes = (ids) => [
  ['01-chat-long', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.layout}'); await w(1200); document.querySelector('.pm-conv-content')?.closest('[class*=overflow-y]')?.scrollTo(0, 0); return true })()`, 1800],
  ['02-chat-code-table', `(async () => { ${w} const s = [...document.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 50 && getComputedStyle(e).overflowY.match(/auto|scroll/) && e.querySelector('.message-item')); s && (s.scrollTop = s.scrollHeight); return true })()`, 1200],
  ['03-drawer-open', `(async () => { ${w} window.__promaDrawer.open(); return true })()`, 900],
  ['04-drawer-mid-swipe', `(async () => { ${w} window.__promaDrawer.close(); await w(400); window.__promaDrawer.progress(0.55); return true })()`, 300],
  ['05-keyboard', `(async () => { ${w} window.__promaDrawer.open(); await w(400); window.__promaDrawer.close(); await w(500); document.querySelector('.ProseMirror')?.focus(); document.documentElement.classList.add('pm-keyboard'); return true })()`, 900],
  ['06-more-sheet', `(async () => { ${reset} ${click('[data-testid="pm-more"]')}; return true })()`, 1000],
  ['07-popover-sheet', `(async () => { ${reset} const b = document.querySelector('.model-selector-trigger') ; b?.click(); await w(200); return !!b })()`, 1000],
  ['08-agent-tools', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.tools}'); return true })()`, 2200],
  ['09-agent-sub', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.sub}'); return true })()`, 2200],
  ['10-planning', `(async () => { ${reset} window.__promaDrawer.open(); await w(500); [...document.querySelectorAll('[data-testid="pm-drawer"] button, [data-testid="pm-drawer"] [role=button]')].find((x) => x.textContent.trim() === '定时任务')?.click(); return true })()`, 1500],
  ['11-settings', `(async () => { ${reset} window.__promaDrawer.open(); await w(500); const g = document.querySelector('[data-testid="pm-drawer"] [aria-label*="设置"]'); g?.click(); return !!g })()`, 1500],
]
