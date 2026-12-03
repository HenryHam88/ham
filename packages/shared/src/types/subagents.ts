/**
 * 子代理（Agent 模式 dispatch_subagents）共享类型：主进程运行管理器、IPC 与界面进度面板共用。
 *
 * 设计为可复用的运行内核：后续「科研模式」（文献检索子代理、引用质检）可直接复用
 * RunSpec / QA 评分标准 / 看门狗 / 汇总等接口，只需替换任务说明、评分标准与工具配置。
 */

/** 子代理种类：light = 模型 + 联网 + 共享笔记板；full = 再加工作区文件读写与命令行 */
export type SubagentKind = 'light' | 'full'

/** 单个子代理的生命周期状态 */
export type SubagentStatus =
  | 'queued'      // 排队等待并发名额
  | 'running'     // 运行中（含调用模型、执行工具）
  | 'retrying'    // 遇到限流 / 网络错误，退避等待中
  | 'reviewing'   // 结果交给质检
  | 'redo'        // 质检打回，等待重做
  | 'done'        // 完成（可能附带「未通过质检」标记）
  | 'failed'      // 失败（可重跑）
  | 'stopped'     // 被用户或看门狗停止（可重跑）

/** 整次运行的状态 */
export type SubagentRunStatus =
  | 'awaiting_confirmation' // 超过阈值，等待用户确认
  | 'running'
  | 'aggregating'           // 分层汇总中
  | 'done'
  | 'partial'               // 完成，但有失败 / 停止的子代理
  | 'failed'
  | 'stopped'
  | 'cancelled'             // 用户在确认阶段取消
  | 'interrupted'           // 应用被杀 / 重启，未跑完（可继续）

/** 结构化结果（每个子代理必须按此格式交付，JSON 校验） */
export interface SubagentResult {
  /** 结论（直接回答任务） */
  conclusion: string
  /** 支撑结论的要点 / 证据 */
  evidence: string[]
  /** 来源（URL、文件路径或「推理」） */
  sources: string[]
  /** 把握程度 0–1 */
  confidence: number
  /** 投票任务的简短答案（用于自洽性比对） */
  answer?: string
  /** 扩展字段（科研模式等可放入引用、DOI 等） */
  extra?: Record<string, unknown>
}

export type QaVerdict = 'pass' | 'fail' | 'unsure'

/** 质检结果 */
export interface SubagentQaReview {
  verdict: QaVerdict
  reasons: string[]
  checks?: Partial<Record<'on_task' | 'no_fabrication' | 'sources_cited' | 'format', boolean>>
  model?: string
  at: number
}

/** 看门狗告警 */
export interface WatchdogWarning {
  kind: 'stuck' | 'timeout' | 'loop' | 'drift' | 'burn_rate' | 'duplicate' | 'budget'
  /** 关联的子代理（运行级告警为空） */
  taskId?: string
  message: string
  action: 'warn' | 'stop' | 'reassign' | 'throttle'
  at: number
}

/** 界面与持久化共用的子代理视图 */
export interface SubagentTaskView {
  id: string
  title: string
  brief: string
  kind: SubagentKind
  important?: boolean
  /** 自洽性投票分组（同组 3–5 个独立子代理） */
  voteGroup?: string
  status: SubagentStatus
  /** 一行实时状态（如「搜索：xxx」「429 限流，3 秒后重试」） */
  activity?: string
  /** 最近几步工具调用（不含完整内容） */
  recentTools?: string[]
  attempts: number
  qaRedos: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  startedAt?: number
  finishedAt?: number
  result?: SubagentResult
  /** 未能解析出结构化结果时保留的原始文本 */
  rawText?: string
  qa?: SubagentQaReview
  /** 结果未通过质检但已达重做上限 */
  qaUnresolved?: boolean
  error?: string
  /** 精简视图（高频广播）：不带 brief / result 原文，只带置信度；展开时再取完整视图 */
  light?: boolean
  confidence?: number
}

export interface SubagentRunCounts {
  total: number
  queued: number
  running: number
  done: number
  failed: number
  stopped: number
}

export interface SubagentVoteOutcome {
  group: string
  answers: Array<{ taskId: string; answer: string }>
  agreed: boolean
  winner?: string
  decidedBy: 'majority' | 'qa' | 'debate' | 'none'
  note?: string
}

/** 运行概要（面板头部；高频广播只发这个和变化的子代理） */
export interface SubagentRunSummary {
  runId: string
  sessionId: string
  toolUseIds: string[]
  status: SubagentRunStatus
  goal: string
  counts: SubagentRunCounts
  kinds: { light: number; full: number }
  tokens: { input: number; output: number; cached: number; qa: number; aggregate: number }
  model: string
  qaModel?: string
  concurrency: { light: number; full: number; effective: number; adaptive: boolean; fullPower: boolean }
  qaStats: { reviewed: number; passed: number; failed: number; redos: number }
  warnings: WatchdogWarning[]
  votes?: SubagentVoteOutcome[]
  createdAt: number
  startedAt?: number
  finishedAt?: number
  /** 等待确认时的提示 */
  confirmation?: { count: number; light: number; full: number; threshold: number }
  /** 分层汇总进度（汇总中） */
  aggregateProgress?: string
  /** 最终汇总（完成后） */
  finalSummary?: string
  error?: string
}

export interface SubagentRunDetail extends SubagentRunSummary {
  tasks: SubagentTaskView[]
}

/** 广播事件：概要 + 变化的子代理（增量） */
export interface SubagentRunUpdate {
  summary: SubagentRunSummary
  changed: SubagentTaskView[]
  /** 是否为完整快照（首次 / 重新同步） */
  full?: boolean
}

export interface SubagentModelRef { channelId: string; modelId: string }

/** 用户设置（~/.proma/subagents.json） */
export interface SubagentSettings {
  enabled: boolean
  /** 轻量子代理并发（1–500，默认 8） */
  lightConcurrency: number
  /** 完整子代理并发（默认 4；未开全力模式时最多 16） */
  fullConcurrency: number
  /** 全力模式：并发可拉满到 500，不自适应降速，不弹 50+ 确认 */
  fullPower: boolean
  /** 已展示过全力模式提示 */
  fullPowerWarned: boolean
  /** 自适应并发（AIMD；全力模式下忽略） */
  adaptive: boolean
  /** 子代理专用模型（空 = 跟随当前对话模型） */
  model: SubagentModelRef | null
  qa: {
    enabled: boolean
    /** 质检模型（空 = 自动挑一个与子代理不同的模型；只有一个时用同一个） */
    model: SubagentModelRef | null
    /** 结果较多时的抽查比例 0–1 */
    sampleRate: number
    /** 打回重做上限 */
    maxRedo: number
  }
  watchdog: {
    enabled: boolean
    /** 多少秒没有任何进展视为卡住 */
    stuckSeconds: number
    /** 单个子代理最长运行分钟数 */
    timeoutMinutes: number
    /** 单个子代理 token 上限 */
    perTaskTokenBudget: number
    /** 每分钟 token 消耗告警阈值（0 = 不限） */
    burnRatePerMinute: number
    /** 单次运行 token 总预算（0 = 不限） */
    runTokenBudget: number
  }
  /** 多代理辩论（仅在投票分歧且质检无法判断时作为最后一步；默认关） */
  debate: boolean
  /** 单个子代理最多工具轮次 */
  maxTurns: { light: number; full: number }
}

export const SUBAGENT_HARD_MAX = 500
export const SUBAGENT_FULL_DEFAULT_CAP = 16
export const SUBAGENT_CONFIRM_THRESHOLD = 50

export const SUBAGENT_IPC = {
  GET_SETTINGS: 'subagents:get-settings',
  SET_SETTINGS: 'subagents:set-settings',
  GET_RUN: 'subagents:get-run',
  GET_RUN_BY_TOOL: 'subagents:get-run-by-tool',
  GET_TASK: 'subagents:get-task',
  LIST_RUNS: 'subagents:list-runs',
  CONFIRM: 'subagents:confirm',
  STOP_RUN: 'subagents:stop-run',
  STOP_TASK: 'subagents:stop-task',
  RERUN_TASK: 'subagents:rerun-task',
  RERUN_FAILED: 'subagents:rerun-failed',
  RESUME_RUN: 'subagents:resume-run',
  /** 主进程 → 界面广播 */
  UPDATE: 'subagents:update',
} as const
