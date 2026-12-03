/**
 * WebSearchSettings —「联网搜索」设置（安卓本地版）
 *
 * 搜索服务：自动 / DeepSeek / 博查 / Tavily；各自 API Key（加密保存在内核）+ 测试。
 * 官方 DeepSeek 与阿里百炼渠道在 Chat 模式自带联网，不需要这里的 Key；其它模型与 Agent 模式用这里的搜索服务。
 * 网页读取（WebFetch）在本机直接抓取，不需要 Key；有 DeepSeek Key 时，需要 JS 渲染的网页会退回 DeepSeek 抓取接口。
 */
import * as React from 'react'
import { CheckCircle2, Globe, Loader2, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '../ui/button'
import { SettingsCard, SettingsRow, SettingsSecretInput, SettingsSection, SettingsSelect } from './primitives'
import { androidInvoke, cleanIpcError } from '@/lib/android-invoke'

interface SearchView {
  provider: 'auto' | 'deepseek' | 'bocha' | 'tavily'
  hasDeepseekKey: boolean
  hasBochaKey: boolean
  hasTavilyKey: boolean
  deepseekChannelKeyAvailable: boolean
  active: 'deepseek' | 'bocha' | 'tavily' | null
}
interface TestResult { ok: boolean; label?: string; count?: number; sample?: string; ms?: number; error?: string }

const LABEL: Record<string, string> = { deepseek: 'DeepSeek 搜索', bocha: '博查搜索', tavily: 'Tavily' }
const PROVIDER_OPTIONS = [
  { value: 'auto', label: '自动（DeepSeek → 博查 → Tavily）' },
  { value: 'deepseek', label: 'DeepSeek 搜索（约 5 元 / 千次）' },
  { value: 'bocha', label: '博查搜索（国内结果好，有免费额度）' },
  { value: 'tavily', label: 'Tavily（海外）' },
]
const KEY_FIELDS = [
  { key: 'deepseekKey', provider: 'deepseek', label: 'DeepSeek API Key', has: 'hasDeepseekKey', desc: '留空时自动复用已配置的官方 DeepSeek 模型渠道的 Key。platform.deepseek.com 获取。' },
  { key: 'bochaKey', provider: 'bocha', label: '博查 API Key', has: 'hasBochaKey', desc: 'open.bochaai.com 获取，新用户送免费调用次数。' },
  { key: 'tavilyKey', provider: 'tavily', label: 'Tavily API Key', has: 'hasTavilyKey', desc: 'tavily.com 获取。' },
] as const

export function WebSearchSettings(): React.ReactElement {
  const [view, setView] = React.useState<SearchView | null>(null)
  const [drafts, setDrafts] = React.useState<Record<string, string>>({})
  const [testing, setTesting] = React.useState<string | null>(null)
  const [results, setResults] = React.useState<Record<string, TestResult>>({})
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    androidInvoke<SearchView>('web-services:get-search').then(setView).catch((e) => setError(cleanIpcError(e)))
  }, [])

  const save = async (patch: Record<string, string>): Promise<SearchView | null> => {
    try {
      const next = await androidInvoke<SearchView>('web-services:set-search', patch)
      setView(next)
      return next
    } catch (e) {
      toast.error(cleanIpcError(e))
      return null
    }
  }

  const test = async (provider?: string): Promise<void> => {
    const k = provider ?? 'active'
    setTesting(k)
    try {
      const r = await androidInvoke<TestResult>('web-services:test-search', provider ? { provider } : {})
      setResults((prev) => ({ ...prev, [k]: r }))
    } catch (e) {
      setResults((prev) => ({ ...prev, [k]: { ok: false, error: cleanIpcError(e) } }))
    } finally {
      setTesting(null)
    }
  }

  if (error) return <div className="text-sm text-destructive">{error}</div>
  if (!view) return <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" />正在读取…</div>

  const activeText = view.active
    ? `当前使用：${LABEL[view.active]}${view.active === 'deepseek' && !view.hasDeepseekKey ? '（复用模型渠道的 Key）' : ''}`
    : '当前没有可用的搜索服务：联网时只能读取网页链接'

  return (
    <div className="space-y-8" data-testid="pm-web-settings">
      <SettingsSection title="联网搜索" description="在输入栏点地球图标（联网，窄屏在「⋯」里）后，模型可以搜索网页并读取网页内容。每个对话单独记住开关。">
        <SettingsCard>
          <SettingsRow label="自带联网的渠道" icon={<Globe className="size-4 text-sky-500" />}
            description="Chat 模式下，官方 DeepSeek 渠道使用 DeepSeek 自带的联网搜索与链接阅读；阿里百炼（通义千问）渠道使用百炼联网搜索，都不需要下方的 Key。其它模型和 Agent 模式使用下方的搜索服务。" />
          <SettingsSelect label="搜索服务" value={view.provider} options={PROVIDER_OPTIONS}
            onValueChange={(v) => void save({ provider: v })}
            description={activeText} />
          <div className="px-4 pb-3">
            <Button size="sm" variant="outline" disabled={testing !== null || !view.active} onClick={() => void test()}>
              {testing === 'active' ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : null}测试当前搜索服务
            </Button>
            <TestLine r={results.active} />
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="API Key" description="Key 用系统密钥加密保存在本机，只用于对应的搜索接口。">
        <SettingsCard>
          {KEY_FIELDS.map((f) => {
            const has = view[f.has]
            const draft = drafts[f.key] ?? ''
            return (
              <div key={f.key} className="border-b border-border/50 last:border-b-0">
                <SettingsSecretInput label={f.label + (has ? '（已保存）' : '')} description={f.desc} value={draft}
                  placeholder={has ? '已保存，输入新 Key 可替换' : '粘贴 API Key'}
                  onChange={(v) => setDrafts((prev) => ({ ...prev, [f.key]: v }))} />
                <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
                  <Button size="sm" disabled={!draft.trim()} onClick={() => void save({ [f.key]: draft }).then((n) => { if (n) { setDrafts((p) => ({ ...p, [f.key]: '' })); toast.success('已保存') } })}>保存</Button>
                  {has && <Button size="sm" variant="ghost" onClick={() => void save({ [f.key]: '' })}>清除</Button>}
                  <Button size="sm" variant="outline" disabled={testing !== null || (!has && !(f.provider === 'deepseek' && view.deepseekChannelKeyAvailable))} onClick={() => void test(f.provider)}>
                    {testing === f.provider ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : null}测试
                  </Button>
                </div>
                <div className="px-4 pb-3 -mt-2"><TestLine r={results[f.provider]} /></div>
              </div>
            )
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="网页读取" description="WebFetch 在手机上直接抓取网页正文，不另外收费；需要 JS 渲染或抓取失败的网页，有 DeepSeek Key 时会改用 DeepSeek 抓取接口。出于安全考虑，不会抓取本机或局域网地址。">
        <div />
      </SettingsSection>
    </div>
  )
}

function TestLine({ r }: { r?: TestResult }): React.ReactElement | null {
  if (!r) return null
  return r.ok
    ? <div className="mt-2 flex items-start gap-1.5 text-xs text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />{r.label} 可用：{r.count} 条结果，{r.ms} ms{r.sample ? `（${r.sample.slice(0, 40)}）` : ''}</div>
    : <div className="mt-2 flex items-start gap-1.5 text-xs text-destructive"><XCircle className="mt-0.5 size-3.5 shrink-0" />{r.error}</div>
}
