const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const reset = `for (let i = 0; i < 8; i++) { if (!window.__promaMobileBack?.()) break; await w(200) } window.__promaDrawer?.close?.(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(200);`
const open = `${reset} if (!document.querySelector('[data-testid="pm-nav-settings"]')) { window.__promaDrawer?.open?.(); await w(500) } (document.querySelector('[data-testid="pm-nav-settings"]') || [...document.querySelectorAll('button')].find((b) => /设置/.test((b.getAttribute('aria-label') || '') + (b.title || ''))))?.click(); await w(700); document.querySelector('[aria-label="返回设置列表"]')?.click(); await w(400); [...document.querySelectorAll('button')].find((x) => x.textContent.trim().startsWith('联网搜索'))?.click(); await w(1200);`
const edit = (name) => `${open} [...document.querySelectorAll('[data-testid="pm-web-row"] button')].find((x) => x.textContent.includes(${JSON.stringify(name)}))?.click(); await w(700);`
export const scenes = () => [
  ['d1-list', `(async () => { ${w} ${open} return !!document.querySelector('[data-testid="pm-web-settings"]') })()`, 800],
  ['d2-deepseek-editor', `(async () => { ${w} ${edit('河菊中转')} const label = document.body.innerText.includes('接口地址'); document.querySelector('input,textarea')?.scrollIntoView({block:'center'}); return label })()`, 800],
  ['d3-deepseek-test', `(async () => { ${w} ${edit('河菊中转')} document.querySelector('[data-testid="pm-web-test"]')?.click(); await w(2500); document.querySelector('[data-testid="pm-web-test-result"]')?.scrollIntoView({block:'center'}); return !!document.querySelector('[data-testid="pm-web-test-result"]') })()`, 800],
]
