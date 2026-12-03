import { describe, expect, test } from 'bun:test'
import { collectSubagentDispatches, extractRunId } from './subagent-runs'

const turn = (name = 'dispatch_subagents', result?: string) => [
  { type: 'assistant', message: { content: [{ type: 'text', text: '派出子代理' }, { type: 'tool_use', id: 'call_1', name, input: {} }] } },
  ...(result ? [{ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: result }] }] } }] : []),
]

describe('collectSubagentDispatches', () => {
  test('流式中只有 tool_use：返回 id，无运行 id', () => {
    expect(collectSubagentDispatches(turn())).toEqual([{ toolUseId: 'call_1' }])
  })
  test('有结果时解析运行 id', () => {
    expect(collectSubagentDispatches(turn('dispatch_subagents', '子代理运行 sa-mi2k3x-a1b2c3：共 3 个'))).toEqual([{ toolUseId: 'call_1', runId: 'sa-mi2k3x-a1b2c3' }])
  })
  test('带前缀的工具名也识别；其它工具忽略', () => {
    expect(collectSubagentDispatches(turn('mcp__proma__dispatch_subagents'))).toHaveLength(1)
    expect(collectSubagentDispatches(turn('subagent_results'))).toHaveLength(0)
  })
  test('extractRunId', () => {
    expect(extractRunId('xx sa-abc-0f0f0f yy')).toBe('sa-abc-0f0f0f')
    expect(extractRunId('none')).toBeUndefined()
  })
})
