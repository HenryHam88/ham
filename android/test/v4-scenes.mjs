/** v4 自查场景：抽屉目的地、全宽表格、欢迎页、浅色会话、新手引导 */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const reset = `${w} for (let i = 0; i < 6; i++) { if (!window.__promaMobileBack?.()) break; await w(200) } document.documentElement.classList.remove('pm-keyboard'); window.__promaDrawer?.close?.(); await w(200);`
const drawerClick = (label) => `(async () => { ${reset} window.__promaDrawer.open(); await w(500); const b = [...document.querySelectorAll('[data-testid="pm-drawer"] button')].find((x) => x.getAttribute('aria-label') === ${JSON.stringify(label)}); b?.click(); await w(400); return { clicked: !!b, drawerClosed: !document.querySelector('[data-testid="pm-drawer"]')?.getBoundingClientRect().width || getComputedStyle(document.querySelector('.pm-drawer-root')||document.body).visibility === 'hidden', title: document.querySelector('[data-testid="pm-title"]')?.textContent, view: document.querySelector('[data-testid="pm-title"]')?.getAttribute('data-title') } })()`
export const scenes = (ids) => [
  ['01-chat-long', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.layout}'); await w(1200); return true })()`, 1600],
  ['02-table', `(async () => { ${w} const s = [...document.querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY.match(/auto|scroll/) && e.querySelector('.message-item')); if (s) { const t = s.querySelector('table'); t?.scrollIntoView({ block: 'center' }); } return true })()`, 800],
  ['03-drawer-open', `(async () => { ${w} window.__promaDrawer.open(); return true })()`, 800],
  ['04-drawer-mid-swipe', `(async () => { ${w} window.__promaDrawer.close(); await w(350); window.__promaDrawer.progress(0.55); return true })()`, 300],
  ['05-dest-todo', drawerClick('Todo'), 1400],
  ['06-dest-calendar', drawerClick('日程'), 1400],
  ['07-dest-obsidian', drawerClick('Obsidian'), 1400],
  ['08-dest-automation', drawerClick('定时任务'), 1400],
  ['09-dest-skills', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.tools}'); await w(1200); window.__promaDrawer.open(); await w(500); const b = [...document.querySelectorAll('[data-testid="pm-drawer"] button')].find((x) => x.getAttribute('aria-label') === 'MCP/Skills'); b?.click(); await w(500); return !!b })()`, 1600],
  ['10-welcome', `(async () => { ${reset} window.__promaOpenRoute('new:chat'); await w(2000); return !!document.querySelector('.welcome-empty-state') })()`, 2000],
  ['11-more-sheet', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.layout}'); await w(1000); document.querySelector('[data-testid="pm-more"]')?.click(); return true })()`, 1000],
  ['12-tools-md', `(async () => { ${reset} window.__promaOpenRoute('session:${ids.tools}'); await w(2000); return true })()`, 1800],
  ['o0-reset', `(async () => { await window.electronAPI.updateSettings({ onboardingCompleted: false }); setTimeout(() => location.reload(), 50); return true })()`, 5000],
  ['o1-guide', `(async () => !!document.querySelector('[data-testid="pm-onboarding"]'))()`, 800],
  ['o2-project', `(async () => { document.querySelector('[data-testid="pm-onboarding-next"]')?.click(); await new Promise((r) => setTimeout(r, 300)); return true })()`, 800],
  ['o9-done', `(async () => { document.querySelector('[data-testid="pm-onboarding-next"]')?.click(); await new Promise((r) => setTimeout(r, 400)); document.querySelector('[data-testid="pm-onboarding-skip"]')?.click(); await new Promise((r) => setTimeout(r, 800)); return true })()`, 1500],
]
