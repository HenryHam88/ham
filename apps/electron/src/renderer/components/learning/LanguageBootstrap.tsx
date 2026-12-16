/**
 * 启动时读取界面语言 / 英语学习设置，并在变化时立即切换界面语言；挂载全局点词弹层。
 */
import * as React from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { effectiveUiLanguageAtom, englishLearningAtom, uiLanguageAtom } from '@/atoms/language-learning'
import { setUiLang } from '@/lib/i18n/dom-i18n'
import { WordPopoverHost } from './WordPopoverHost'

export function LanguageBootstrap(): React.ReactElement {
  const [, setUi] = useAtom(uiLanguageAtom)
  const [, setLearning] = useAtom(englishLearningAtom)
  const effective = useAtomValue(effectiveUiLanguageAtom)

  React.useEffect(() => {
    window.electronAPI?.getSettings?.()
      .then((s) => {
        setUi(s.uiLanguage === 'en' ? 'en' : 'zh')
        if (s.englishLearning) setLearning(s.englishLearning)
      })
      .catch(() => undefined)
  }, [setUi, setLearning])

  React.useEffect(() => {
    void setUiLang(effective)
  }, [effective])

  return <WordPopoverHost />
}
