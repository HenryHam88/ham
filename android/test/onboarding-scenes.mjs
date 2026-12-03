/** 手机版新手引导截图：重置 onboardingCompleted 后刷新，逐步点「下一步」 */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const next = `(async () => { ${w} document.querySelector('[data-testid="pm-onboarding-next"]')?.click(); await w(300); return !!document.querySelector('[data-testid="pm-onboarding"]') })()`
export const scenes = () => [
  ['o0-reset', `(async () => { await window.electronAPI.updateSettings({ onboardingCompleted: false }); setTimeout(() => location.reload(), 50); return true })()`, 5000],
  ['o1-guide', `(async () => !!document.querySelector('[data-testid="pm-onboarding"]'))()`, 800],
  ...['o2-project', 'o3-files', 'o4-subagent', 'o5-automation', 'o6-memory', 'o7-tools', 'o8-faq'].map((n) => [n, next, 900]),
  ['o9-done', `(async () => { ${w} document.querySelector('[data-testid="pm-onboarding-next"]')?.click(); await w(800); return true })()`, 1500],
]
