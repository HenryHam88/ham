/**
 * 联网搜索 / 生图设置与开关的 IPC（web-services:* 通道；界面经 window.__promaTransport 调用）
 */
import { ipcMain } from 'electron'
import { randomBytes } from 'node:crypto'
import {
  readWebServices, writeWebServices, encryptSecret, decryptSecret, findDeepSeekChannelKey, isWebEnabled, setWebEnabled,
  listSearchServices, resolveSearchChain, resolveService, serviceLabel, type SearchServiceStored,
} from './config'
import { getWebFetchFn, getWebStatus } from './service'
import { WebToolError, isOfficialDeepSeekToolsBase, normalizeDeepSeekBase } from './search-core'
import {
  pullModelList, pullSearxngConfig, SEARCH_KIND_LABEL, testSearchService, type SearchServiceKind,
} from './search-services'
import { registerImageGenIpc } from '../image-gen/ipc'

const KINDS = Object.keys(SEARCH_KIND_LABEL) as SearchServiceKind[]

export interface SearchServiceView {
  id: string
  kind: SearchServiceKind
  name: string
  kindLabel: string
  enabled: boolean
  hasKey: boolean
  /** DeepSeek：没有单独的 Key 但有官方 DeepSeek 渠道可复用 */
  keyFromChannel: boolean
  /** 配置完整、会参与搜索链 */
  ready: boolean
  baseUrl?: string
  cx?: string
  engines?: string[]
  categories?: string[]
  available?: SearchServiceStored['available']
  custom?: SearchServiceStored['custom']
  model?: SearchServiceStored['model']
}

function view(s: SearchServiceStored): SearchServiceView {
  const hasKey = !!s.key
  return {
    id: s.id, kind: s.kind, name: serviceLabel(s), kindLabel: SEARCH_KIND_LABEL[s.kind], enabled: s.enabled,
    hasKey, keyFromChannel: s.kind === 'deepseek' && !hasKey && isOfficialDeepSeekToolsBase(s.baseUrl) && !!findDeepSeekChannelKey(), ready: !!resolveService(s),
    baseUrl: s.baseUrl, cx: s.cx, engines: s.engines, categories: s.categories, available: s.available, custom: s.custom, model: s.model,
  }
}

export function getSearchServicesView(): { services: SearchServiceView[]; chain: Array<{ id: string; label: string }> } {
  return { services: listSearchServices().map(view), chain: resolveSearchChain().map((x) => ({ id: x.id, label: x.label })) }
}

export interface SearchServiceDraft {
  id?: string
  kind: SearchServiceKind
  name?: string
  enabled?: boolean
  /** undefined = 不改；'' = 清除；其它 = 新 Key（明文，保存时加密） */
  key?: string
  baseUrl?: string
  cx?: string
  engines?: string[]
  categories?: string[]
  custom?: SearchServiceStored['custom']
  model?: SearchServiceStored['model']
}

function validateDraft(d: SearchServiceDraft): string | null {
  if (!KINDS.includes(d.kind)) return '不支持的搜索服务类型'
  if (['searxng', 'custom', 'model'].includes(d.kind)) {
    const u = (d.baseUrl ?? '').trim()
    if (!u) return '请填写接口地址'
    try { const p = new URL(u); if (p.protocol !== 'http:' && p.protocol !== 'https:') return '接口地址只能是 http / https' } catch { return '接口地址不是有效的网址（需要以 http:// 或 https:// 开头）' }
  }
  if (d.kind === 'deepseek' && (d.baseUrl ?? '').trim()) {
    try { normalizeDeepSeekBase(d.baseUrl) } catch (e) { return e instanceof Error ? e.message : '接口地址不是有效的网址（需要以 http:// 或 https:// 开头）' }
  }
  if (d.kind === 'custom') {
    const c = d.custom
    if (!c) return '请配置请求方式与结果映射'
    if (!c.map?.results?.trim() && c.map?.results !== '') return '请填写结果数组的路径（根就是数组时填 $）'
    if (!c.map?.url?.trim()) return '请填写「网址」字段的路径'
    if (c.method === 'POST' && c.bodyTemplate?.trim()) {
      try { JSON.parse(c.bodyTemplate.replaceAll('{query}', 'q').replaceAll('{count}', '5').replaceAll('{key}', 'k')) } catch { return '请求体模板不是有效的 JSON（{query} 要放在引号里，{count} 不加引号）' }
    }
  }
  if (d.kind === 'model') {
    if (!d.model?.modelId?.trim()) return '请填写或拉取并选择模型'
    if (d.model.extraBody?.trim()) { try { const v = JSON.parse(d.model.extraBody); if (!v || typeof v !== 'object' || Array.isArray(v)) return '额外请求参数必须是 JSON 对象' } catch { return '额外请求参数不是有效的 JSON' } }
  }
  if (d.kind === 'google' && d.cx !== undefined && !d.cx.trim() && !d.id) return null
  return null
}

function applyDraft(base: SearchServiceStored | undefined, d: SearchServiceDraft): SearchServiceStored {
  const next: SearchServiceStored = { ...(base ?? { id: '', kind: d.kind, enabled: true }), kind: base?.kind ?? d.kind }
  if (d.name !== undefined) { const n = d.name.trim(); if (n) next.name = n; else delete next.name }
  if (d.enabled !== undefined) next.enabled = !!d.enabled
  if (d.key !== undefined) { const k = d.key.trim(); if (k) next.key = encryptSecret(k); else delete next.key }
  if (d.baseUrl !== undefined) {
    const t = d.baseUrl.trim()
    if (!t) delete next.baseUrl
    else if ((d.kind ?? next.kind) === 'deepseek') next.baseUrl = normalizeDeepSeekBase(t)
    else next.baseUrl = t.replace(/\/+$/, '') || undefined
  }
  if (d.cx !== undefined) next.cx = d.cx.trim() || undefined
  if (d.engines !== undefined) next.engines = d.engines.filter(Boolean)
  if (d.categories !== undefined) next.categories = d.categories.filter(Boolean)
  if (d.custom !== undefined) next.custom = d.custom
  if (d.model !== undefined) next.model = { modelId: d.model.modelId.trim(), ...(d.model.extraBody?.trim() ? { extraBody: d.model.extraBody.trim() } : {}) }
  return next
}

/** 用草稿（未保存的编辑）覆盖已保存的配置，Key 未改时沿用已保存的 */
function effective(d: SearchServiceDraft): SearchServiceStored {
  const base = d.id ? listSearchServices().find((x) => x.id === d.id) : undefined
  const merged = applyDraft(base, { ...d, enabled: true })
  merged.id = base?.id ?? d.id ?? 'draft'
  return merged
}

export function registerWebServicesIpc(): void {
  ipcMain.handle('web-services:search-list', () => getSearchServicesView())

  ipcMain.handle('web-services:search-save', (_e, d: SearchServiceDraft) => {
    const err = validateDraft(d)
    if (err) throw new Error(err)
    const cfg = readWebServices()
    const list = cfg.search.services ?? (cfg.search.services = [])
    const i = d.id ? list.findIndex((x) => x.id === d.id) : -1
    if (i >= 0) list[i] = applyDraft(list[i], d)
    else {
      const created = applyDraft(undefined, { ...d, enabled: d.enabled ?? true })
      created.id = `${d.kind}-${randomBytes(3).toString('hex')}`
      list.push(created)
    }
    writeWebServices(cfg)
    return getSearchServicesView()
  })

  ipcMain.handle('web-services:search-delete', (_e, opts: { id: string }) => {
    const cfg = readWebServices()
    cfg.search.services = (cfg.search.services ?? []).filter((x) => x.id !== opts?.id)
    writeWebServices(cfg)
    return getSearchServicesView()
  })

  ipcMain.handle('web-services:search-toggle', (_e, opts: { id: string; enabled: boolean }) => {
    const cfg = readWebServices()
    const s = (cfg.search.services ?? []).find((x) => x.id === opts?.id)
    if (!s) throw new Error('找不到这个搜索服务')
    s.enabled = !!opts.enabled
    writeWebServices(cfg)
    return getSearchServicesView()
  })

  /** 重新排序：ids 为新的完整顺序（缺失的追加在最后） */
  ipcMain.handle('web-services:search-order', (_e, opts: { ids: string[] }) => {
    const cfg = readWebServices()
    const list = cfg.search.services ?? []
    const byId = new Map(list.map((x) => [x.id, x]))
    const out: SearchServiceStored[] = []
    for (const id of opts?.ids ?? []) { const x = byId.get(id); if (x) { out.push(x); byId.delete(id) } }
    cfg.search.services = [...out, ...byId.values()]
    writeWebServices(cfg)
    return getSearchServicesView()
  })

  /** 检测：真实搜一次（草稿可未保存），返回条数 / 耗时 / 首条标题 / 失败原因 */
  ipcMain.handle('web-services:search-test', async (_e, d: SearchServiceDraft) => {
    const err = validateDraft(d)
    if (err) return { ok: false, code: 'bad_request', reason: '配置不完整', error: err }
    const svc = resolveService(effective(d))
    if (!svc) {
      const needRelayKey = d.kind === 'deepseek' && !isOfficialDeepSeekToolsBase(d.baseUrl)
      return { ok: false, code: 'not_configured', reason: '配置不完整', error: needRelayKey
        ? '填写了中转站地址后，必须使用该中转站自己的 Key，不能复用官方 DeepSeek 渠道的 Key'
        : '还没有填写这个搜索服务必需的 Key / 地址' }
    }
    return testSearchService(svc, await getWebFetchFn())
  })

  /** 拉取：model 类型取 /models 模型列表；SearXNG 取 /config 的引擎与分类。结果缓存在服务上（已保存时） */
  ipcMain.handle('web-services:search-pull', async (_e, d: SearchServiceDraft) => {
    const eff = effective(d)
    const key = decryptSecret(eff.key)
    try {
      const fetchFn = await getWebFetchFn()
      if (!eff.baseUrl) throw new WebToolError('请先填写接口地址', 'not_configured')
      let available: NonNullable<SearchServiceStored['available']>
      if (eff.kind === 'model') available = { models: await pullModelList(eff.baseUrl, key, fetchFn) }
      else if (eff.kind === 'searxng') { const x = await pullSearxngConfig(eff.baseUrl, key, fetchFn); available = { engines: x.engines, categories: x.categories } }
      else throw new WebToolError('这个类型不支持拉取', 'bad_request')
      if (d.id) {
        const cfg = readWebServices()
        const s = (cfg.search.services ?? []).find((x) => x.id === d.id)
        if (s) { s.available = { ...s.available, ...available }; writeWebServices(cfg) }
      }
      return { ok: true, available }
    } catch (error) {
      return { ok: false, error: error instanceof WebToolError ? error.message : String(error) }
    }
  })

  // 兼容旧界面 / 旧调用
  ipcMain.handle('web-services:get-search', () => getSearchServicesView())

  ipcMain.handle('web-services:get-toggle', (_e, id: string) => isWebEnabled(id))
  ipcMain.handle('web-services:set-toggle', (_e, opts: { id: string; enabled: boolean }) => {
    if (!opts?.id) throw new Error('缺少对话 ID')
    setWebEnabled(opts.id, !!opts.enabled)
    return !!opts.enabled
  })
  ipcMain.handle('web-services:status', (_e, opts?: { channelId?: string; mode?: 'chat' | 'agent'; modelId?: string }) => getWebStatus(opts?.channelId, opts?.mode ?? 'chat', opts?.modelId))

  registerImageGenIpc()
}
