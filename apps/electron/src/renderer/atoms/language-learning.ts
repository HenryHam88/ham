/**
 * 界面语言与英语学习模式（全局状态）
 * - 启动时由 LanguageBootstrap 从设置读取；设置页修改后同步更新
 * - 英语学习模式开启时界面强制英文
 */
import { atom } from 'jotai'
import type { EnglishLearningSettings, UiLanguage } from '@/types/settings'

export const uiLanguageAtom = atom<UiLanguage>('zh')
export const englishLearningAtom = atom<EnglishLearningSettings>({ enabled: false })

/** 实际生效的界面语言 */
export const effectiveUiLanguageAtom = atom<UiLanguage>((get) => (get(englishLearningAtom).enabled || get(uiLanguageAtom) === 'en' ? 'en' : 'zh'))

/** 英语学习模式是否开启 */
export const learningEnabledAtom = atom((get) => get(englishLearningAtom).enabled)
