import { describe, expect, test } from 'bun:test'
import { collectGeneratedImagePaths, extractGeneratedImagePaths } from './generated-images'

const FILE = '/home/u/.proma/agent-workspaces/default/workspace-files/generated-images/image-2026-12-03T15-22-00-912.png'

/** 复现 android.6 真机现场：Agent 模式 1 次 generate_image，随后助手文字里提到文件名（正文只剩一个文件芯片） */
function turn(): unknown[] {
  return [
    { type: 'assistant', message: { content: [
      { type: 'text', text: '好的，我来生成。' },
      { type: 'tool_use', id: 'call_1', name: 'generate_image', input: { prompt: '东方美女图' } },
    ] } },
    { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: `已用 豆包 Seedream（doubao-seedream-4-0）生成 1 张图片，已显示给用户，文件：${FILE}。` }] },
    ] } },
    { type: 'assistant', message: { content: [
      { type: 'text', text: `已为你生成东方美女图，保存为 \`${FILE.split('/').pop()}\`。` },
    ] } },
  ]
}

describe('generate_image 结果始终能在回复正文里显示成图片（android.6 回归）', () => {
  test('工具结果 + 助手文字提到文件名：仍能收集到图片路径', () => {
    expect(collectGeneratedImagePaths(turn())).toEqual([FILE])
  })

  test('重启 / 重开旧会话（消息经 JSON 持久化往返）后仍然成立', () => {
    expect(collectGeneratedImagePaths(JSON.parse(JSON.stringify(turn())))).toEqual([FILE])
  })

  test('助手文字完全没提文件名也能收集到', () => {
    const t = turn().slice(0, 2)
    expect(collectGeneratedImagePaths(t)).toEqual([FILE])
  })

  test('结果内容是纯字符串、MCP 前缀工具名同样识别', () => {
    const t = turn() as any[]
    t[0].message.content[1].name = 'mcp__proma__generate_image'
    t[1].message.content[0].content = `已生成，文件：${FILE}。`
    expect(collectGeneratedImagePaths(t)).toEqual([FILE])
  })

  test('多张图：按「、」拆分并去重', () => {
    const b = FILE.replace('.png', '-b.png')
    const t = turn() as any[]
    t[1].message.content[0].content = [{ type: 'text', text: `已生成 2 张，文件：${FILE}、${b}、${FILE}。` }]
    expect(collectGeneratedImagePaths(t)).toEqual([FILE, b])
  })

  test('失败的调用、其它工具的结果不产生图片', () => {
    const t = turn() as any[]
    t[1].message.content[0].is_error = true
    expect(collectGeneratedImagePaths(t)).toEqual([])
    const u = turn() as any[]
    u[0].message.content[1].name = 'Write'
    expect(collectGeneratedImagePaths(u)).toEqual([])
  })

  test('extractGeneratedImagePaths：无「文件：」前缀时回退到路径匹配；非图片扩展名忽略', () => {
    expect(extractGeneratedImagePaths(`保存在 ${FILE} 了`)).toEqual([FILE])
    expect(extractGeneratedImagePaths('文件：/a/b.txt。')).toEqual([])
  })
})
