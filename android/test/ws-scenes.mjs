/** 联网搜索设置截图 */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const clickText = (t) => `[...document.querySelectorAll('button')].find((x) => x.textContent.trim().includes(${JSON.stringify(t)}))?.click()`
const reset = `for (let i = 0; i < 8; i++) { if (!window.__promaMobileBack?.()) break; await w(200) } window.__promaDrawer?.close?.(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(200);`
const open = `${reset} if (!document.querySelector('[data-testid="pm-nav-settings"]')) { window.__promaDrawer?.open?.(); await w(500) } (document.querySelector('[data-testid="pm-nav-settings"]') || [...document.querySelectorAll('button')].find((b) => /设置/.test((b.getAttribute('aria-label') || '') + (b.title || ''))))?.click(); await w(700); document.querySelector('[aria-label="返回设置列表"]')?.click(); await w(400); [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith('联网搜索'))?.click(); await w(1200);`
const edit = (name) => `${open} [...document.querySelectorAll('[data-testid="pm-web-row"] button')].find((x) => x.textContent.includes(${JSON.stringify(name)}))?.click(); await w(600);`
export const scenes = () => [
  ['w1-list', `(async () => { ${w} ${open} return true })()`, 1500],
  ['w2-add-picker', `(async () => { ${w} ${open} document.querySelector('[data-testid="pm-web-add"]')?.click(); await w(500); return true })()`, 800],
  ['w3-custom-editor', `(async () => { ${w} ${edit('公司内部搜索')} return true })()`, 800],
  ['w4-custom-test', `(async () => { ${w} ${edit('公司内部搜索')} document.querySelector('[data-testid="pm-web-test"]')?.click(); await w(2500); document.querySelector('[data-testid="pm-web-test-result"]')?.scrollIntoView({block:'center'}); return !!document.querySelector('[data-testid="pm-web-preview"]') })()`, 800],
  ['w5-searxng-pull', `(async () => { ${w} ${edit('我的 SearXNG')} document.querySelector('[data-testid="pm-web-pull"]')?.click(); await w(2000); document.querySelector('[data-testid="pm-web-pull-result"]')?.scrollIntoView({block:'center'}); return true })()`, 800],
  ['w6-model-fail', `(async () => { ${w} ${edit('Perplexity sonar')} document.querySelector('[data-testid="pm-web-test"]')?.click(); await w(2500); document.querySelector('[data-testid="pm-web-test-result"]')?.scrollIntoView({block:'center'}); return true })()`, 800],
]
