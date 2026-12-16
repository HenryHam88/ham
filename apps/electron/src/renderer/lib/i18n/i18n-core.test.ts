import { describe, expect, test } from 'bun:test'
import { buildTemplates, normalizeKey, translateTemplateList } from './i18n-core'
import dict from './en-dict.json'

describe('i18n-core', () => {
  test('normalizeKey 合并空白', () => {
    expect(normalizeKey('  新建\u00a0 对话 \n  下一行 ')).toBe('新建 对话\n下一行')
  })

  test('模板匹配与占位符顺序', () => {
    const t = buildTemplates({ '共 {0} 条，已选 {1} 条': '{1} of {0} selected', '{0}个': '{0} items', '删除 {0}？': 'Delete {0}?' })
    expect(t.length).toBe(2) // “{0}个”字面太短，不作为模板
    expect(translateTemplateList('共 12 条，已选 3 条', t)).toBe('3 of 12 selected')
    expect(translateTemplateList('删除 运行中？', t, (s) => (s === '运行中' ? 'Running' : s))).toBe('Delete Running?')
    expect(translateTemplateList('毫无关系', t)).toBeNull()
  })

  test('词典包含新增界面文案且占位符数量一致', () => {
    const d = dict as Record<string, string>
    for (const k of ['语言与学习', '翻译', '收起翻译', '语法纠正', '重试', '去设置', '配置备份']) expect(d[k]).toBeTruthy()
    for (const [k, v] of Object.entries(d)) {
      expect((k.match(/\{\d+\}/g) ?? []).length).toBe((v.match(/\{\d+\}/g) ?? []).length)
    }
  })
})
