/**
 * ThinkingDefaultsSettings - 新会话 / 新对话的全局默认思考深度
 *
 * 优先级：会话（对话）里的显式选择 > 模型编辑页里的模型默认档 > 这里的全局默认 > 模型内置默认。
 * 「跟随各模型默认」必须写 null（undefined 经 WebSocket 会被丢掉，旧值会残留）。
 * 全局档位落到具体模型上时会就近降档（例如模型最高只到「高」）。
 */

import * as React from 'react'
import { useAtom } from 'jotai'
import { THINKING_LEVEL_LABELS, THINKING_LEVEL_ORDER, type AgentThinkingLevel } from '@proma/shared'
import { agentDefaultThinkingLevelAtom, chatDefaultThinkingLevelAtom } from '@/atoms/thinking-atoms'
import { toast } from 'sonner'
import { SettingsCard, SettingsSection, SettingsSelect } from './primitives'

const FOLLOW_MODEL = '__model__'

const OPTIONS = [
  { value: FOLLOW_MODEL, label: '跟随各模型默认' },
  ...THINKING_LEVEL_ORDER.map((level) => ({ value: level, label: THINKING_LEVEL_LABELS[level] })),
]

function toValue(level: AgentThinkingLevel | undefined): string {
  return level ?? FOLLOW_MODEL
}

function fromValue(value: string): AgentThinkingLevel | undefined {
  return value === FOLLOW_MODEL ? undefined : (value as AgentThinkingLevel)
}

export function ThinkingDefaultsSettings(): React.ReactElement {
  const [agentDefault, setAgentDefault] = useAtom(agentDefaultThinkingLevelAtom)
  const [chatDefault, setChatDefault] = useAtom(chatDefaultThinkingLevelAtom)

  const save = React.useCallback(async (
    key: 'defaultThinkingLevel' | 'defaultChatThinkingLevel',
    next: AgentThinkingLevel | undefined,
    previous: AgentThinkingLevel | undefined,
    setLocal: (level: AgentThinkingLevel | undefined) => void,
  ): Promise<void> => {
    setLocal(next)
    try {
      await window.electronAPI.updateSettings({ [key]: next ?? null })
    } catch (error) {
      console.error('[思考默认] 保存失败:', error)
      setLocal(previous)
      toast.error('保存默认思考深度失败')
    }
  }, [])

  return (
    <SettingsSection
      title="默认思考深度"
      description="新会话 / 新对话默认用的思考深度。会话里单独选过的档位、模型编辑页里给某个模型设的默认档位优先；模型不支持所选档位时自动就近降档。"
    >
      <SettingsCard>
        <SettingsSelect
          label="Agent 新会话"
          value={toValue(agentDefault)}
          options={OPTIONS}
          onValueChange={(value) => { void save('defaultThinkingLevel', fromValue(value), agentDefault, setAgentDefault) }}
        />
        <SettingsSelect
          label="Chat 新对话"
          value={toValue(chatDefault)}
          options={OPTIONS}
          onValueChange={(value) => { void save('defaultChatThinkingLevel', fromValue(value), chatDefault, setChatDefault) }}
        />
      </SettingsCard>
    </SettingsSection>
  )
}
