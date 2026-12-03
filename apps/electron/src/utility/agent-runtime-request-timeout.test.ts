import { describe, expect, test } from 'bun:test'
import { AGENT_RUNTIME_METHODS } from '@proma/shared'
import { ASK_USER_QUESTION_TIMEOUT_MS, getParentRequestTimeoutMs, SUBAGENT_DISPATCH_TIMEOUT_MS } from './agent-runtime-request-timeout'

describe('getParentRequestTimeoutMs', () => {
  test('Given dispatch_subagents custom tool Then waits for long runs', () => {
    expect(getParentRequestTimeoutMs(AGENT_RUNTIME_METHODS.CAPABILITY_CUSTOM_TOOL, { toolName: 'dispatch_subagents' })).toBe(SUBAGENT_DISPATCH_TIMEOUT_MS)
  })
  test('Given other custom tools Then keeps the 2-minute default', () => {
    expect(getParentRequestTimeoutMs(AGENT_RUNTIME_METHODS.CAPABILITY_CUSTOM_TOOL, { toolName: 'WebSearch' })).toBe(120_000)
    expect(getParentRequestTimeoutMs(AGENT_RUNTIME_METHODS.CAPABILITY_CUSTOM_TOOL, { toolName: 'subagent_results' })).toBe(120_000)
  })
  test('Given AskUserQuestion Then 15 minutes', () => {
    expect(getParentRequestTimeoutMs(AGENT_RUNTIME_METHODS.CAPABILITY_CAN_USE_TOOL, { toolName: 'AskUserQuestion' })).toBe(ASK_USER_QUESTION_TIMEOUT_MS)
  })
})
