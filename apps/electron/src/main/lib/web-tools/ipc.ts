/**
 * 联网搜索 / 生图设置与开关的 IPC（web-services:* 通道；界面经 window.__promaTransport 调用）
 */
import { ipcMain } from 'electron'
import { readWebServices, writeWebServices, encryptSecret, findDeepSeekChannelKey, isWebEnabled, setWebEnabled, type SearchProviderId } from './config'
import { getWebStatus, getWebFetchFn, SEARCH_PROVIDER_LABEL, resolveSearchProvider } from './service'
import { searchWeb, WebToolError, type ConcreteSearchProvider } from './search-core'
import { decryptSecret } from './config'
import { registerImageGenIpc } from '../image-gen/ipc'

const PROVIDERS: SearchProviderId[] = ['auto', 'deepseek', 'bocha', 'tavily']

export function getSearchSettingsView(): Record<string, unknown> {
  const s = readWebServices().search
  return {
    provider: s.provider,
    hasDeepseekKey: !!s.deepseekKey,
    hasBochaKey: !!s.bochaKey,
    hasTavilyKey: !!s.tavilyKey,
    deepseekChannelKeyAvailable: !!findDeepSeekChannelKey(),
    active: resolveSearchProvider()?.provider ?? null,
  }
}

export function registerWebServicesIpc(): void {
  ipcMain.handle('web-services:get-search', () => getSearchSettingsView())

  ipcMain.handle('web-services:set-search', (_e, patch: { provider?: SearchProviderId; deepseekKey?: string; bochaKey?: string; tavilyKey?: string }) => {
    const cfg = readWebServices()
    if (patch.provider && PROVIDERS.includes(patch.provider)) cfg.search.provider = patch.provider
    for (const k of ['deepseekKey', 'bochaKey', 'tavilyKey'] as const) {
      if (patch[k] === undefined) continue
      const v = patch[k]!.trim()
      if (v) cfg.search[k] = encryptSecret(v)
      else delete cfg.search[k]
    }
    writeWebServices(cfg)
    return getSearchSettingsView()
  })

  /** 用一个真实搜索验证 Key（provider 省略时测试「自动」解析出的服务） */
  ipcMain.handle('web-services:test-search', async (_e, opts?: { provider?: ConcreteSearchProvider }) => {
    const cfg = readWebServices().search
    let provider: ConcreteSearchProvider | undefined = opts?.provider
    let key = ''
    if (provider === 'deepseek') key = decryptSecret(cfg.deepseekKey) || findDeepSeekChannelKey()
    else if (provider === 'bocha') key = decryptSecret(cfg.bochaKey)
    else if (provider === 'tavily') key = decryptSecret(cfg.tavilyKey)
    else { const r = resolveSearchProvider(); provider = r?.provider; key = r?.key ?? '' }
    if (!provider || !key) return { ok: false, error: '还没有填写这个搜索服务的 API Key' }
    const started = Date.now()
    try {
      const results = await searchWeb(provider, key, 'Proma AI', 3, await getWebFetchFn())
      return { ok: true, provider, label: SEARCH_PROVIDER_LABEL[provider], count: results.length, sample: results[0]?.title ?? '', ms: Date.now() - started }
    } catch (error) {
      return { ok: false, provider, error: error instanceof WebToolError ? error.message : String(error) }
    }
  })

  ipcMain.handle('web-services:get-toggle', (_e, id: string) => isWebEnabled(id))
  ipcMain.handle('web-services:set-toggle', (_e, opts: { id: string; enabled: boolean }) => {
    if (!opts?.id) throw new Error('缺少对话 ID')
    setWebEnabled(opts.id, !!opts.enabled)
    return !!opts.enabled
  })
  ipcMain.handle('web-services:status', (_e, opts?: { channelId?: string; mode?: 'chat' | 'agent'; modelId?: string }) => getWebStatus(opts?.channelId, opts?.mode ?? 'chat', opts?.modelId))

  registerImageGenIpc()
}
