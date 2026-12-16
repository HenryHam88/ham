/**
 * 点词范围：包在消息正文外层。MessageResponse 在范围内且英语学习模式开启时才把单词包成可点的 span。
 * data-learn-id 让全局点词弹层找到所属消息（取原文作上下文 / 缓存键）。
 */
import * as React from 'react'
import { messageTextRegistry } from './learning-client'

export const LearnWordsContext = React.createContext(false)

interface LearnScopeProps {
  messageId: string
  text: string
  enabled: boolean
  children: React.ReactNode
}

export function LearnScope({ messageId, text, enabled, children }: LearnScopeProps): React.ReactElement {
  React.useEffect(() => {
    if (!enabled) return
    messageTextRegistry.set(messageId, text)
  }, [enabled, messageId, text])
  if (!enabled) return <>{children}</>
  return (
    <LearnWordsContext.Provider value>
      <div data-learn-id={messageId} className="contents">
        {children}
      </div>
    </LearnWordsContext.Provider>
  )
}
