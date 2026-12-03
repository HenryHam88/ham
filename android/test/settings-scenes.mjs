/** 设置各子页截图：按列表文字点进去，截图后返回列表 */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const open = (label) => `(async () => { ${w} document.querySelector('[data-testid="pm-nav-settings"]')?.click(); await w(500); document.querySelector('[aria-label="返回设置列表"]')?.click(); await w(400); const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return !!b })()`
const LABELS = ['本机（安卓）', '通用设置', '模型配置', '视觉助手', '提示词管理', '代理设置', '语音输入', '远程连接', '快捷键管理', '数据迁移', '磁盘管理', '外观设置', 'Proma 新手引导', '关于/更新']
export const scenes = () => [
  ['s00-list', `(async () => { ${w} document.querySelector('[data-testid="pm-nav-settings"]')?.click(); await w(500); document.querySelector('[aria-label="返回设置列表"]')?.click(); return true })()`],
  ...LABELS.map((l, i) => [`s${String(i + 1).padStart(2, '0')}-${l.replace(/[（）/ ]/g, '')}`, open(l), 2000]),
]
