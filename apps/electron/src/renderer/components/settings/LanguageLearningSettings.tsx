/**
 * 设置 →「语言与学习」
 * - 界面语言：中文（默认）/ English，立即生效并保存
 * - 英语学习模式：开启后界面切英文、AI 只用英文回答；点词看中文释义、消息可翻译、英文消息语法纠错
 * - 翻译模型：从已配置的模型中选择；未选时自动使用 deepseek-flash 等 DeepSeek 模型
 */
import * as React from 'react'
import { useAtom } from 'jotai'
import { BookOpenCheck, Languages } from 'lucide-react'
import { englishLearningAtom, uiLanguageAtom } from '@/atoms/language-learning'
import type { EnglishLearningSettings } from '@/types/settings'
import { ModelSelector } from '@/components/chat/ModelSelector'
import { Switch } from '@/components/ui/switch'
import { androidInvoke } from '@/lib/android-invoke'
import { SettingsCard, SettingsRow, SettingsSection, SettingsSegmentedControl } from './primitives'

export function LanguageLearningSettings(): React.ReactElement {
  const [uiLanguage, setUiLanguage] = useAtom(uiLanguageAtom)
  const [learning, setLearning] = useAtom(englishLearningAtom)
  const [autoModel, setAutoModel] = React.useState<{ channelId: string; modelId: string } | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  React.useEffect(() => {
    androidInvoke<{ channelId: string; modelId: string } | null>('learning:default-model').then(setAutoModel).catch(() => setAutoModel(null))
  }, [])

  const saveLanguage = async (value: string): Promise<void> => {
    const next = value === 'en' ? 'en' : 'zh'
    const prev = uiLanguage
    setUiLanguage(next)
    try {
      await window.electronAPI.updateSettings({ uiLanguage: next })
      setError(null)
    } catch (e) {
      setUiLanguage(prev)
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const saveLearning = async (next: EnglishLearningSettings): Promise<void> => {
    const prev = learning
    setLearning(next)
    setSaving(true)
    try {
      await window.electronAPI.updateSettings({ englishLearning: next })
      setError(null)
    } catch (e) {
      setLearning(prev)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const selected = learning.channelId && learning.modelId ? { channelId: learning.channelId, modelId: learning.modelId } : autoModel

  return (
    <div className="space-y-8" data-testid="language-learning-settings">
      <SettingsSection title="界面语言" description="切换后菜单、按钮、提示和设置页立即换成所选语言。">
        <SettingsCard>
          <SettingsSegmentedControl
            label="语言"
            description={learning.enabled ? '英语学习模式开启时界面固定为英文。' : undefined}
            value={learning.enabled ? 'en' : uiLanguage}
            disabled={learning.enabled}
            onValueChange={(v) => void saveLanguage(v)}
            options={[{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }]}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="英语学习模式" description="在日常对话里练英语：AI 只用英文回答，看不懂的地方随点随查。">
        <SettingsCard>
          <SettingsRow
            label="开启英语学习模式"
            icon={<BookOpenCheck className="size-4 text-emerald-500" />}
            description="界面切换为英文，AI 只用英文回答。点击消息里的英文单词查看中文意思；每条消息下方有「翻译」按钮；你发送的英文会在后台检查语法。"
          >
            <Switch
              checked={learning.enabled}
              disabled={saving}
              data-testid="learning-toggle"
              onCheckedChange={(enabled) => void saveLearning({ ...learning, enabled, enabledAt: enabled ? Date.now() : learning.enabledAt })}
            />
          </SettingsRow>
          <SettingsRow
            label="翻译模型"
            icon={<Languages className="size-4 text-sky-500" />}
            description={learning.channelId && learning.modelId
              ? '用于翻译、单词释义和语法纠错。更换后只影响之后的新翻译，已有翻译继续可用。'
              : autoModel
                ? `未选择时自动使用 ${autoModel.modelId}。`
                : '还没有可用的 DeepSeek 模型，请选择一个已配置的模型。'}
          >
            <div data-testid="learning-model-select">
              <ModelSelector
                externalSelectedModel={selected}
                excludedProviders={['openai-codex', 'github-copilot']}
                showChannelInTrigger
                onModelSelect={(model) => void saveLearning({ ...learning, channelId: model.channelId, modelId: model.modelId })}
              />
            </div>
          </SettingsRow>
        </SettingsCard>
        {error && <p className="mt-2 text-xs text-destructive" role="alert">{error}</p>}
      </SettingsSection>
    </div>
  )
}
