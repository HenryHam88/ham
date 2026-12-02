/**
 * 远程客户端浮层（原生 DOM 实现，不依赖 Proma 的 React 树）：
 * - 首次启动：填写服务器地址 + 访问令牌
 * - 连接状态提示条（断线/重连中）
 * - 服务器发来的"远程对话框"：选择服务器上的文件/文件夹、从手机上传、保存/下载、确认框
 * - 通知：打开链接、下载文件、复制到剪贴板、系统通知
 * - 关于页（致谢 Proma、AGPL 源码链接）与连接设置
 */
import './overlay.css'
import type { ServerNotice, ServerRequest, Transport } from './transport'
import { clearConnection, defaultServerUrl, isNativeApp, normalizeServerUrl, saveConnection } from './settings'
import { openExternal, showLocalNotification } from './native'

declare const __BRANDING__: { appName: string; appNameEn: string; upstreamName: string; upstreamUrl: string; sourceUrl: string; license: string; appId: string }
declare const __APP_VERSION__: string
declare const __MOBILE_VERSION__: string
export const BRANDING = __BRANDING__

function root(): HTMLElement {
  let r = document.getElementById('pm-root')
  if (!r) { r = document.createElement('div'); r.id = 'pm-root'; document.body.appendChild(r) }
  return r
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Array<Node | string>): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v
    else e.setAttribute(k, v)
  }
  for (const c of children) e.append(c)
  return e
}

function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`
}

// ─────────────── 浮层栈（安卓返回键优先关闭最上层） ───────────────

const sheetStack: Array<{ node: HTMLElement; onCancel: () => void }> = []

function openSheet(build: (close: () => void) => HTMLElement, onCancel: () => void): () => void {
  const backdrop = el('div', { class: 'pm-backdrop' })
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    backdrop.remove()
    const idx = sheetStack.findIndex((s) => s.node === backdrop)
    if (idx >= 0) sheetStack.splice(idx, 1)
  }
  const sheet = build(close)
  sheet.classList.add('pm-sheet')
  backdrop.appendChild(sheet)
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) { onCancel(); close() } })
  root().appendChild(backdrop)
  sheetStack.push({ node: backdrop, onCancel: () => { onCancel(); close() } })
  return close
}

/** 安卓返回键：关闭最上层浮层，返回 true 表示已处理 */
export function closeTopSheet(): boolean {
  const top = sheetStack[sheetStack.length - 1]
  if (!top) return false
  top.onCancel()
  return true
}

export function toast(message: string, action?: { label: string; run: () => void }, ms = 4000): void {
  const t = el('div', { class: 'pm-toast' }, el('span', { text: message }))
  if (action) {
    const b = el('button', { text: action.label })
    b.onclick = () => { action.run(); t.remove() }
    t.appendChild(b)
  }
  root().appendChild(t)
  setTimeout(() => t.remove(), ms)
}

// ─────────────── 首次启动设置 ───────────────

export function showSetup(errorText?: string, prefill?: { serverUrl?: string }): void {
  document.getElementById('root')!.style.display = 'none'
  const r = root()
  r.innerHTML = ''
  const serverInput = el('input', { class: 'pm-input', placeholder: 'https://1-2-3-4.sslip.io', inputmode: 'url', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' })
  serverInput.value = prefill?.serverUrl ?? defaultServerUrl()
  const tokenInput = el('input', { class: 'pm-input', placeholder: '服务器安装时显示的访问令牌', type: 'password', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' })
  const err = el('div', { class: 'pm-error', text: errorText ?? '' })
  const btn = el('button', { class: 'pm-btn primary', text: '连接' })
  const icon = el('img', { src: './icon.svg', alt: '' })
  const card = el('div', { class: 'pm-card' },
    icon,
    el('h1', { text: BRANDING.appName }),
    el('div', { class: 'pm-hint', text: `连接到你自己的 ${BRANDING.upstreamName} 服务器。服务器地址与访问令牌在服务器安装完成时会显示（也可在服务器上运行 proma-server-token 重新生成）。` }),
    el('div', { class: 'pm-label', text: '服务器地址' }), serverInput,
    el('div', { class: 'pm-label', text: '访问令牌' }), tokenInput,
    err, btn,
    el('div', { class: 'pm-hint', text: '提示：请使用 https:// 地址。http:// 只适合在家里局域网临时测试，令牌会以明文传输。' }),
  )
  r.appendChild(el('div', { class: 'pm-setup' }, card))

  const submit = async (): Promise<void> => {
    err.textContent = ''
    const serverUrl = normalizeServerUrl(serverInput.value)
    const token = tokenInput.value.trim()
    if (!serverUrl || !token) { err.textContent = '请填写服务器地址和访问令牌'; return }
    btn.disabled = true
    btn.textContent = '正在连接…'
    try {
      const health = await fetch(`${serverUrl}/api/health`, { cache: 'no-store' }).then((r) => r.json() as Promise<{ ok?: boolean; name?: string }>)
      if (!health?.ok || health.name !== 'proma-server') throw new Error('该地址不是 Proma 服务器')
      const auth = await fetch(`${serverUrl}/api/auth/check`, { headers: { Authorization: `Bearer ${token}` } })
      if (auth.status === 429) throw new Error('尝试次数过多，请 15 分钟后再试')
      if (!auth.ok) throw new Error('访问令牌不正确')
      saveConnection({ serverUrl, token })
      location.reload()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      err.textContent = /Failed to fetch|NetworkError|Load failed/i.test(msg)
        ? '无法连接服务器：请检查地址、服务器是否在运行、防火墙/安全组是否放行端口，以及 HTTPS 证书是否有效'
        : msg
      btn.disabled = false
      btn.textContent = '连接'
    }
  }
  btn.onclick = () => void submit()
  tokenInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') void submit() })
}

// ─────────────── 连接状态条 ───────────────

let banner: HTMLElement | null = null
let onlineHideTimer: number | undefined

export function showConnState(state: string, detail?: string, retry?: () => void): void {
  const r = root()
  if (!banner) { banner = el('div', { class: 'pm-banner' }); r.appendChild(banner) }
  window.clearTimeout(onlineHideTimer)
  banner.innerHTML = ''
  banner.className = 'pm-banner'
  banner.style.display = 'flex'
  if (state === 'online') {
    banner.classList.add('online')
    banner.append('已连接服务器')
    onlineHideTimer = window.setTimeout(() => { if (banner) banner.style.display = 'none' }, 1500)
  } else if (state === 'connecting') {
    banner.append('正在连接服务器…')
  } else if (state === 'offline') {
    banner.append(`连接已断开，正在重连…${detail ? `（${detail}）` : ''}`)
    if (retry) { const b = el('button', { text: '立即重试' }); b.onclick = retry; banner.append(b) }
  } else if (state === 'auth-failed') {
    banner.append(detail || '访问令牌无效')
    const b = el('button', { text: '重新登录' })
    b.onclick = () => { clearConnection(); location.reload() }
    banner.append(b)
  }
}

export function hideBanner(): void { if (banner) banner.style.display = 'none' }

// ─────────────── 远程对话框 ───────────────

interface OpenDialogOptions { title?: string; defaultPath?: string; properties?: string[]; filters?: Array<{ name: string; extensions: string[] }>; buttonLabel?: string }
interface FsEntry { name: string; path: string; isDirectory: boolean; size: number }
interface FsList { path: string; parent: string | null; home: string; uploads: string; entries: FsEntry[]; truncated: boolean }

const pendingCloses = new Map<string, () => void>()

export function handleServerRequest(t: Transport, req: ServerRequest): void {
  if (pendingCloses.has(req.i)) return
  const respond = (v: unknown): void => { pendingCloses.delete(req.i); t.respond(req.i, v) }
  let close: () => void = () => {}
  if (req.k === 'open-dialog') close = openDialog(t, req.p as OpenDialogOptions, respond)
  else if (req.k === 'save-dialog') close = saveDialog(req.p as { title?: string; defaultPath?: string }, respond)
  else if (req.k === 'message-box') close = messageBox(req.p as { title?: string; message: string; detail?: string; buttons?: string[]; cancelId?: number }, respond)
  else { respond(undefined); return }
  pendingCloses.set(req.i, close)
}

export function handleRequestDone(id: string): void {
  pendingCloses.get(id)?.()
  pendingCloses.delete(id)
}

function openDialog(t: Transport, opts: OpenDialogOptions, respond: (v: unknown) => void): () => void {
  const props = opts.properties ?? ['openFile']
  const wantDir = props.includes('openDirectory')
  const wantFile = props.includes('openFile') || !wantDir
  const multi = props.includes('multiSelections')
  const exts = (opts.filters ?? []).flatMap((f) => f.extensions).filter((e) => e !== '*').map((e) => e.toLowerCase())
  const selected = new Set<string>()
  let current: FsList | null = null

  return openSheet((close) => {
    const wrap = el('div')
    const pathLine = el('div', { class: 'pm-path' })
    const list = el('div', { class: 'pm-list' })
    const err = el('div', { class: 'pm-error' })
    const confirm = el('button', { class: 'pm-btn primary', text: opts.buttonLabel || (wantDir && !wantFile ? '选择此文件夹' : '确定') })
    const upload = el('button', { class: 'pm-btn', text: '📱 从手机上传' })
    const up = el('button', { class: 'pm-btn', text: '⬆ 上一级' })
    const home = el('button', { class: 'pm-btn', text: '🏠 主目录' })
    const newDir = el('button', { class: 'pm-btn', text: '＋ 新建文件夹' })
    const cancel = el('button', { class: 'pm-btn', text: '取消' })
    const fileInput = el('input', { type: 'file', style: 'display:none' })
    if (multi) fileInput.multiple = true
    if (exts.length) fileInput.accept = exts.map((e) => `.${e}`).join(',')

    const updateConfirm = (): void => {
      confirm.disabled = wantFile && !wantDir ? selected.size === 0 : false
    }
    const render = (): void => {
      if (!current) return
      pathLine.textContent = `服务器：${current.path}`
      list.innerHTML = ''
      for (const entry of current.entries) {
        if (!entry.isDirectory && !wantFile) continue
        if (!entry.isDirectory && exts.length && !exts.includes(entry.name.split('.').pop()?.toLowerCase() ?? '')) continue
        const item = el('div', { class: `pm-item${selected.has(entry.path) ? ' sel' : ''}` },
          el('span', { text: entry.isDirectory ? '📁' : '📄' }), el('span', { text: entry.name }),
          el('span', { class: 'pm-size', text: entry.isDirectory ? '' : fmtSize(entry.size) }))
        item.onclick = () => {
          if (entry.isDirectory && !(wantDir && multi && selected.size > 0)) { void load(entry.path); return }
          if (!multi) selected.clear()
          if (selected.has(entry.path)) selected.delete(entry.path); else selected.add(entry.path)
          render()
        }
        if (entry.isDirectory && wantDir) {
          item.oncontextmenu = (e) => { e.preventDefault(); if (!multi) selected.clear(); selected.add(entry.path); render() }
        }
        list.appendChild(item)
      }
      if (!list.children.length) list.appendChild(el('div', { class: 'pm-item', text: '（空）' }))
      updateConfirm()
    }
    const load = async (p?: string): Promise<void> => {
      err.textContent = ''
      try {
        const res = await t.fetchApi(`/api/fs/list${p ? `?path=${encodeURIComponent(p)}` : ''}`)
        const data = await res.json() as FsList & { error?: string }
        if (!res.ok) throw new Error(data.error || '无法读取目录')
        current = data
        render()
      } catch (e) { err.textContent = e instanceof Error ? e.message : String(e) }
    }
    up.onclick = () => { if (current?.parent) void load(current.parent) }
    home.onclick = () => void load()
    newDir.onclick = async () => {
      const name = prompt('新文件夹名称')
      if (!name || !current) return
      await t.fetchApi('/api/fs/mkdir', { method: 'POST', body: JSON.stringify({ path: `${current.path}/${name}` }) })
      void load(current.path)
    }
    upload.onclick = () => fileInput.click()
    fileInput.onchange = async () => {
      const files = [...(fileInput.files ?? [])]
      if (!files.length) return
      upload.disabled = true
      const paths: string[] = []
      try {
        for (const [i, f] of files.entries()) {
          upload.textContent = `上传中 ${i + 1}/${files.length}…`
          const res = await t.fetchApi('/api/upload', { method: 'POST', body: f, headers: { 'X-File-Name': encodeURIComponent(f.name), ...(wantDir && current ? { 'X-Target-Dir': encodeURIComponent(current.path) } : {}) } })
          const data = await res.json() as { path?: string; error?: string }
          if (!res.ok || !data.path) throw new Error(data.error || '上传失败')
          paths.push(data.path)
        }
        if (wantFile) { respond({ canceled: false, filePaths: paths }); close(); return }
        toast(`已上传 ${paths.length} 个文件到 ${current?.path}`)
        void load(current?.path)
      } catch (e) {
        err.textContent = e instanceof Error ? e.message : String(e)
      } finally {
        upload.disabled = false
        upload.textContent = '📱 从手机上传'
      }
    }
    confirm.onclick = () => {
      const filePaths = selected.size ? [...selected] : (wantDir && current ? [current.path] : [])
      if (!filePaths.length) return
      respond({ canceled: false, filePaths })
      close()
    }
    cancel.onclick = () => { respond({ canceled: true, filePaths: [] }); close() }

    wrap.append(
      el('h2', { text: opts.title || (wantDir && !wantFile ? '选择服务器上的文件夹' : '选择文件') }),
      el('p', { text: wantFile ? '可直接从手机上传，或选择服务器上已有的文件。' : '点文件夹进入；长按可直接选中。' }),
      pathLine,
      el('div', { class: 'pm-row' }, up, home, ...(wantDir ? [newDir] : [])),
      list, err,
      el('div', { class: 'pm-row' }, upload),
      el('div', { class: 'pm-row' }, cancel, confirm),
      fileInput,
    )
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;min-height:0;flex:1'
    void load(opts.defaultPath && opts.defaultPath.startsWith('/') ? opts.defaultPath : undefined)
    return wrap
  }, () => respond({ canceled: true, filePaths: [] }))
}

function saveDialog(opts: { title?: string; defaultPath?: string }, respond: (v: unknown) => void): () => void {
  return openSheet((close) => {
    const wrap = el('div')
    const name = (opts.defaultPath || 'export').split(/[\\/]/).pop() || 'export'
    const pathInput = el('input', { class: 'pm-input' })
    pathInput.value = opts.defaultPath && opts.defaultPath.startsWith('/') ? opts.defaultPath : `~/${name}`
    const download = el('button', { class: 'pm-btn primary', text: '📱 下载到手机' })
    const server = el('button', { class: 'pm-btn', text: '保存到服务器路径' })
    const cancel = el('button', { class: 'pm-btn', text: '取消' })
    download.onclick = () => { respond({ canceled: false, mode: 'download' }); close() }
    server.onclick = () => {
      const p = pathInput.value.trim()
      if (!p) return
      respond({ canceled: false, mode: 'server', filePath: p })
      close()
    }
    cancel.onclick = () => { respond({ canceled: true }); close() }
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px'
    wrap.append(el('h2', { text: opts.title || '保存文件' }), el('p', { text: `文件「${name}」` }), download,
      el('div', { class: 'pm-label', text: '或保存到服务器（绝对路径）' }), pathInput, server, cancel)
    return wrap
  }, () => respond({ canceled: true }))
}

function messageBox(opts: { title?: string; message: string; detail?: string; buttons?: string[]; cancelId?: number }, respond: (v: unknown) => void): () => void {
  const buttons = opts.buttons?.length ? opts.buttons : ['确定']
  const cancelId = opts.cancelId ?? buttons.length - 1
  return openSheet((close) => {
    const wrap = el('div')
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px'
    wrap.append(el('h2', { text: opts.title || opts.message }))
    if (opts.title) wrap.append(el('p', { text: opts.message }))
    if (opts.detail) wrap.append(el('p', { text: opts.detail }))
    const row = el('div', { class: 'pm-row' })
    buttons.forEach((label, i) => {
      const b = el('button', { class: `pm-btn${i === 0 ? ' primary' : ''}`, text: label })
      b.onclick = () => { respond({ response: i }); close() }
      row.appendChild(b)
    })
    wrap.append(row)
    return wrap
  }, () => respond({ response: cancelId }))
}

// ─────────────── 通知 ───────────────

export function handleNotice(t: Transport, n: ServerNotice): void {
  const p = n.p ?? {}
  switch (n.k) {
    case 'open-external':
      void openExternal(String(p.url))
      return
    case 'open-file':
    case 'download': {
      const url = t.absoluteUrl(String(p.url))
      const fileName = String(p.fileName ?? '文件')
      toast(n.k === 'download' ? `「${fileName}」已生成` : `打开「${fileName}」`, { label: '下载/打开', run: () => void openExternal(url) }, 10000)
      return
    }
    case 'show-item': {
      const url = p.url ? t.absoluteUrl(String(p.url)) : null
      toast(`服务器路径：${p.path}`, url ? { label: '下载', run: () => void openExternal(url) } : { label: '复制路径', run: () => void navigator.clipboard?.writeText(String(p.path)) }, 8000)
      return
    }
    case 'clipboard-write':
      if (typeof p.text === 'string') {
        navigator.clipboard?.writeText(p.text).catch(() => toast('复制失败：浏览器不允许访问剪贴板'))
      }
      return
    case 'notification':
      void showLocalNotification(String(p.title ?? BRANDING.appName), String(p.body ?? ''))
      return
    case 'error-box':
      toast(`${p.title}：${String(p.content ?? '').slice(0, 160)}`, undefined, 8000)
      return
    case 'unsupported':
      toast(String(p.message ?? '该功能在远程模式下不可用'))
      return
  }
}

// ─────────────── 菜单 / 关于 ───────────────

export function installMenuButton(t: Transport): void {
  const fab = el('button', { class: 'pm-fab', title: `${BRANDING.appName} 连接与关于`, 'aria-label': '连接与关于', text: '☁' })
  fab.onclick = () => showAbout(t)
  root().appendChild(fab)
}

export function showAbout(t: Transport): void {
  openSheet((close) => {
    const wrap = el('div')
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:10px;overflow:auto'
    const w = t.welcome
    const src = el('a', { href: BRANDING.sourceUrl, text: BRANDING.sourceUrl })
    src.onclick = (e) => { e.preventDefault(); void openExternal(BRANDING.sourceUrl) }
    const up = el('a', { href: BRANDING.upstreamUrl, text: BRANDING.upstreamUrl })
    up.onclick = (e) => { e.preventDefault(); void openExternal(BRANDING.upstreamUrl) }
    const logout = el('button', { class: 'pm-btn danger', text: '退出登录 / 切换服务器' })
    logout.onclick = () => { if (confirm('确定退出登录？需要重新输入服务器地址和令牌。')) { clearConnection(); location.reload() } }
    const devices = el('p', { text: '在线设备：读取中…' })
    void t.fetchApi('/api/devices').then((r) => r.json()).then((d: { devices: unknown[] }) => { devices.textContent = `在线设备：${d.devices.length} 台（所有设备实时同步）` }).catch(() => { devices.textContent = '' })
    const closeBtn = el('button', { class: 'pm-btn', text: '关闭' })
    closeBtn.onclick = close
    wrap.append(
      el('h2', { text: `关于 ${BRANDING.appName}` }),
      el('p', { text: `客户端 ${__MOBILE_VERSION__}（界面基于 ${BRANDING.upstreamName} ${__APP_VERSION__}）${isNativeApp() ? ' · 安卓 App' : ' · 网页版'}` }),
      el('p', { text: `服务器：${t.base}${w ? `（Proma ${w.appVersion} / server ${w.serverVersion}）` : ''}` }),
      devices,
      el('p', { text: `本应用是开源项目 ${BRANDING.upstreamName} 的修改版本（非官方），原作者 ErlichLiu 及 Proma 贡献者。原项目：` }), up,
      el('p', { text: `本应用以 ${BRANDING.license} 协议发布，你有权获取完整源代码：` }), src,
      logout, closeBtn,
    )
    return wrap
  }, () => {})
}
