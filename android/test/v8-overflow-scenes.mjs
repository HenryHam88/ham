/**
 * v8 回归：手机输入栏「⋯」更多菜单里的操作必须先收起菜单再打开自己的弹层（真机反馈：⋯ → 📎 后「添加附件」被菜单盖住，看不到「文件」）。
 * 每个场景返回 { ok, ... }；check 脚本要求全部 ok。宽度 360 px，底部手势条 24 px。
 */
const w = 'const w = (ms) => new Promise((r) => setTimeout(r, ms));'
const reset = `${w} document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(300); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(300);`
const esc = `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(300); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await w(300);`
const openSession = (id) => `window.__promaOpenRoute('session:${id}'); await w(2200); if ([...document.querySelectorAll('span,div,h1,h2')].some((x) => x.children.length === 0 && x.textContent.trim() === '工作区')) { window.__promaMobileBack?.(); await w(600) }`
const overflowState = `(() => { const c = document.querySelector('[data-pm-overflow]'); if (!c) return { present: false }; const wrap = c.parentElement; return { present: true, state: c.getAttribute('data-state'), visible: getComputedStyle(c).visibility !== 'hidden' && getComputedStyle(wrap).visibility !== 'hidden', wrapperPointer: getComputedStyle(wrap).pointerEvents } })()`
const visibleClickable = (sel) => `(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return { found: false }; const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y); const bottomInset = (window.__promaTestInsets && window.__promaTestInsets.bottom) || 0; return { found: true, top: Math.round(r.top), bottom: Math.round(r.bottom), viewport: innerHeight, aboveNavBar: r.bottom <= innerHeight - bottomInset + 0.5, onTop: !!top && (el === top || el.contains(top)), text: el.textContent.trim().slice(0, 30) } })()`
const attachFlow = (id) => `(async () => { ${reset} ${openSession(id)}
  const more = document.querySelector('[aria-label="更多工具"]'); if (!more) return { ok: false, why: 'no overflow button' }
  more.click(); await w(600)
  const before = ${overflowState}
  const attach = document.querySelector('[data-pm-overflow] [data-testid="pm-attach"]')
  if (!attach) return { ok: false, why: 'attach not in overflow', before }
  attach.click(); await w(900)
  const sheet = !!document.querySelector('[data-testid="pm-attach-sheet"]')
  const res = { gallery: (${visibleClickable('[data-testid="pm-attach-gallery"]')}), camera: (${visibleClickable('[data-testid="pm-attach-camera"]')}), file: (${visibleClickable('[data-testid="pm-attach-file"]')}) }
  const after = ${overflowState}
  const ok = before.visible === true && sheet && after.visible === false && after.wrapperPointer === 'none' && ['gallery', 'camera', 'file'].every((k) => res[k].found && res[k].onTop && res[k].aboveNavBar)
  return { ok, sheet, before, after, rows: res }
})()`

// 「更多」里每个会弹出东西的按钮：点击后菜单收起，新弹层在最上层可点
const popupFlow = (id) => `(async () => { ${reset} ${openSession(id)}
  const openMore = async () => { document.querySelector('[aria-label="更多工具"]')?.click(); await w(600) }
  await openMore()
  const labels = [...document.querySelectorAll('[data-pm-overflow] button')].map((b, i) => ({ i, label: b.getAttribute('aria-label') || b.getAttribute('data-testid') || b.textContent.trim().slice(0, 16), popup: b.hasAttribute('aria-haspopup') || b.hasAttribute('aria-expanded') }))
  const results = []
  for (const it of labels.filter((x) => x.popup)) {
    ${esc}
    await openMore()
    const btn = document.querySelectorAll('[data-pm-overflow] button')[it.i]
    if (!btn) { results.push({ label: it.label, ok: false, why: 'gone' }); continue }
    btn.click(); await w(800)
    const ov = ${overflowState}
    const pops = [...document.querySelectorAll('[data-radix-popper-content-wrapper] > [data-state="open"], [role="dialog"][data-state="open"], [role="menu"][data-state="open"]')].filter((el) => !el.hasAttribute('data-pm-overflow') && getComputedStyle(el).visibility !== 'hidden')
    const pop = pops[pops.length - 1]
    let onTop = false, inView = false, topEl = ''
    if (pop) { const r = pop.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + Math.min(r.height / 2, 40); const t = document.elementFromPoint(x, y); onTop = !!t && pop.contains(t); topEl = t ? t.tagName + '.' + String(t.className).slice(0, 60) + '|' + (t.closest('[role=dialog]')?.textContent || '').slice(0, 30) : ''; inView = r.top >= 0 && r.bottom <= innerHeight + 0.5 }
    results.push({ label: it.label, ok: ov.visible === false && !!pop && onTop && inView, overflowHidden: ov.visible === false, popup: !!pop, onTop, inView, topEl, popTag: pop ? pop.tagName + '.' + String(pop.className).slice(0, 50) : '' })
  }
  ${esc}
  return { ok: results.every((r) => r.ok), items: labels.map((l) => l.label), results }
})()`

export const scenes = (ids) => [
  ['o1-agent-overflow-open', `(async () => { ${reset} ${openSession(ids.session)} document.querySelector('[aria-label="更多工具"]')?.click(); await w(600); const s = ${overflowState}; return { ok: s.visible === true, overflow: s, items: [...document.querySelectorAll('[data-pm-overflow] button')].map((b) => b.getAttribute('aria-label') || b.getAttribute('data-testid') || b.textContent.trim()).slice(0, 8) } })()`, 600],
  ['o2-agent-overflow-attach-file', attachFlow(ids.session), 900],
  ['o3-agent-file-click', `(async () => { ${w} const el = document.querySelector('[data-testid="pm-attach-file"]'); if (!el) return { ok: false, why: 'no file row' }; el.click(); await w(900)
    const sheetClosed = !document.querySelector('[data-testid="pm-attach-sheet"]')
    const box = document.querySelector('#pm-root .pm-sheet'); const btns = box ? [...box.querySelectorAll('button')] : []
    const inset = (window.__promaTestInsets && window.__promaTestInsets.bottom) || 0
    const checks = btns.map((b) => { const r = b.getBoundingClientRect(); const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { text: b.textContent.trim(), bottom: Math.round(r.bottom), aboveNavBar: r.bottom <= innerHeight - inset + 0.5, onTop: !!t && b.contains(t) } })
    return { ok: sheetClosed && !!box && checks.length > 0 && checks.every((c) => c.aboveNavBar && c.onTop), sheetClosed, chooser: !!box, viewport: innerHeight, buttons: checks } })()`, 300],
  ['o3b-agent-file-cancel', `(async () => { ${w} const c = [...document.querySelectorAll('#pm-root .pm-sheet button')].find((b) => b.textContent.trim() === '取消'); c?.click(); await w(600); return { ok: !!c && !document.querySelector('#pm-root .pm-sheet') } })()`, 500],
  ['o4-chat-overflow-popups', popupFlow(ids.conv), 900],
  ['o4b-agent-overflow-popups', popupFlow(ids.session), 900],
  ['o5-overflow-web-toggle', `(async () => { ${reset} ${openSession(ids.conv)} document.querySelector('[aria-label="更多工具"]')?.click(); await w(600); const t = document.querySelector('[data-pm-overflow] [data-testid="pm-web-toggle"]'); if (!t) return { ok: true, skipped: 'web toggle not in overflow' }; t.click(); await w(800); const s = ${overflowState}; return { ok: s.visible === false, overflow: s, dialogs: document.querySelectorAll('[role="dialog"],[role="alertdialog"]').length } })()`, 900],
  ['o6-overflow-reopen', `(async () => { ${reset} document.querySelector('[aria-label="更多工具"]')?.click(); await w(600); const s = ${overflowState}; const items = document.querySelectorAll('[data-pm-overflow] button').length; return { ok: s.visible === true && items > 0, overflow: s, items } })()`, 700],
]
