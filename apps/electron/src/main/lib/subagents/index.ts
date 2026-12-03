/**
 * 子代理运行内核的公共出口（dispatch_subagents 与之后的科研模式共用）。
 */
export { SubagentManager, buildReport, type ManagerDeps, type RunOutcome, type StartRunOptions, type SubagentProgress, type ExternalWork } from './manager'
export { type RunSpec, type TaskSpec, parseDispatchInput, expandTasks, specHash } from './run-spec'
export { createQaReviewer, DEFAULT_QA_RUBRIC, shouldReview, type QaRubricItem, type QaReviewer } from './qa'
export { Watchdog, type WatchdogConfig } from './watchdog'
export { aggregateResults } from './aggregate'
export { Blackboard } from './blackboard'
export { RunWebAccess, getSharedWebLimiter } from './web-access'
export { KeyedRateLimiter } from './keyed-limiter'
export { createCoreLlmCaller, type LlmCaller, type LlmTarget, type LlmGate } from './llm'
export { classifyError, isRetriable, backoffDelay, sleep } from './retry'
export type { SubagentTool } from './tools'
