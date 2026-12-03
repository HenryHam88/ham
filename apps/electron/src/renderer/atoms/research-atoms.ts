/** 科研模式：当前打开的项目与子页（不持久化） */
import { atom } from 'jotai'

export type ResearchTab = 'chat' | 'library' | 'manuscript' | 'kb' | 'branches'
export const researchProjectIdAtom = atom<string | null>(null)
export const researchTabAtom = atom<ResearchTab>('chat')
/** 新建科研项目表单是否打开（无项目时直接显示） */
export const researchNewOpenAtom = atom(false)
/** 手机顶栏标题（科研首页 / 当前项目名） */
export const researchTitleAtom = atom('科研')
