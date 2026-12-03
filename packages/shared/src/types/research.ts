/**
 * 科研模式（Research）共享类型
 *
 * 一个科研项目 = 题目 + 6 个阶段（界定问题 → 文献检索 → 综述与空白 → 方案与小型分析 → 写作 → 核查与导出），
 * 数据保存在 ~/.proma/research/<projectId>/（JSON / JSONL，本地优先）。
 */

/** 跑法：全自动（一路跑到底）/ 共同研究（关键节点停下来让用户确认） */
export type ResearchRunMode = 'auto' | 'copilot'

export type ResearchStageId = 'scoping' | 'literature' | 'synthesis' | 'plan' | 'writing' | 'verify'

export const RESEARCH_STAGES: ResearchStageId[] = ['scoping', 'literature', 'synthesis', 'plan', 'writing', 'verify']

export const RESEARCH_STAGE_LABEL: Record<ResearchStageId, string> = {
  scoping: '界定问题',
  literature: '文献检索',
  synthesis: '综述与空白',
  plan: '方案与分析',
  writing: '写作',
  verify: '核查与导出',
}

export type ResearchStageStatus = 'pending' | 'running' | 'gate' | 'done' | 'failed' | 'skipped'

export type LiteratureSourceId = 'openalex' | 'semanticscholar' | 'arxiv' | 'crossref' | 'web'

export const LITERATURE_SOURCE_LABEL: Record<LiteratureSourceId, string> = {
  openalex: 'OpenAlex',
  semanticscholar: 'Semantic Scholar',
  arxiv: 'arXiv',
  crossref: 'Crossref',
  web: '联网搜索',
}

export type CitationStyle = 'gbt7714' | 'apa' | 'ieee'

export const CITATION_STYLE_LABEL: Record<CitationStyle, string> = {
  gbt7714: 'GB/T 7714—2015',
  apa: 'APA 第 7 版',
  ieee: 'IEEE',
}

/** 写作类型：文献综述 / 研究计划书 / 论文初稿 */
export type ManuscriptType = 'review' | 'proposal' | 'paper'

export const MANUSCRIPT_TYPE_LABEL: Record<ManuscriptType, string> = {
  review: '文献综述',
  proposal: '研究计划书',
  paper: '论文初稿',
}

/** 阶段结束后的自动判断：继续 / 补充完善 / 换方向 */
export type StageDecision = 'PROCEED' | 'REFINE' | 'PIVOT'

export interface ResearchModelRef {
  channelId: string
  modelId: string
}

export interface ResearchBudget {
  /** 整个项目的 token 上限（估算值，0 = 不限） */
  maxTokens: number
  /** 纳入综述的论文上限 */
  maxPapers: number
  /** 单次派出的子 Agent 上限 */
  maxSubagents: number
}

export interface ResearchSettings {
  defaultRunMode: ResearchRunMode
  defaultManuscriptType: ManuscriptType
  citationStyle: CitationStyle
  /** 未单独指定阶段模型时使用；为空时用当前 Chat 选中的模型 */
  defaultModel?: ResearchModelRef
  /** 每个阶段单独使用的模型（可选） */
  stageModels: Partial<Record<ResearchStageId, ResearchModelRef>>
  /** 质检（引用支撑核对）模型；最好与写作模型不同 */
  reviewerModel?: ResearchModelRef
  sources: Record<LiteratureSourceId, boolean>
  budget: ResearchBudget
  /** 提供给 OpenAlex / Crossref 礼貌池的联系邮箱（可空） */
  contactEmail?: string
  /** 是否已保存 Semantic Scholar API Key（Key 本身只在内核加密保存） */
  hasSemanticScholarKey?: boolean
  /** 每个阶段最多自动补充（REFINE）几轮 */
  maxRefineRounds: number
}

export interface PaperCard {
  keyPoints: string[]
  method: string
  findings: string
  limitations: string
  /** 与本课题的关系 */
  relevanceNote: string
  /** 卡片依据：摘要 / 全文 / 仅标题 */
  basis: 'abstract' | 'fulltext' | 'title'
}

export type PaperScreen = 'included' | 'excluded' | 'pending'

export interface Paper {
  /** 稳定 ID：doi:<doi> / arxiv:<id> / oa:<W…> / s2:<id> / t:<标题哈希> */
  id: string
  /** BibTeX / 正文引用键，如 vaswani2017attention */
  citeKey: string
  title: string
  authors: string[]
  year?: number
  venue?: string
  doi?: string
  arxivId?: string
  openalexId?: string
  s2Id?: string
  url?: string
  pdfUrl?: string
  abstract?: string
  citationCount?: number
  sources: LiteratureSourceId[]
  /** 0–1 */
  relevance?: number
  screen: PaperScreen
  screenReason?: string
  card?: PaperCard
  /** 用户附加的论文（本地文件） */
  userAdded?: boolean
  localPath?: string
  /** 写作阶段模型提出、经核验后补充进来的文献 */
  suggestedBy?: 'writer'
  /** 引用核验状态（核查阶段写入） */
  verification?: CitationStatus
  addedAt: number
}

export interface ResearchQuestion {
  id: string
  text: string
}

export interface ScopeResult {
  title: string
  questions: ResearchQuestion[]
  scope: string
  keywords: string[]
  /** 检索式（英文为主，兼顾中文） */
  queries: string[]
  exclusions: string[]
}

export interface ResearchTheme {
  id: string
  name: string
  summary: string
  paperIds: string[]
}

export interface ResearchDisagreement {
  topic: string
  positions: { claim: string; paperIds: string[] }[]
}

export interface ResearchGap {
  id: string
  text: string
  paperIds: string[]
}

export interface ResearchIdea {
  id: string
  title: string
  rationale: string
  gapIds: string[]
  /** 1–5 */
  novelty: number
  /** 1–5 */
  feasibility: number
}

export interface SynthesisResult {
  themes: ResearchTheme[]
  stateOfField: string
  disagreements: ResearchDisagreement[]
  gaps: ResearchGap[]
  ideas: ResearchIdea[]
}

export interface ColumnSummary {
  name: string
  kind: 'numeric' | 'categorical' | 'empty'
  n: number
  missing: number
  mean?: number
  sd?: number
  median?: number
  min?: number
  max?: number
  q1?: number
  q3?: number
  /** 分类变量：前若干个取值与计数 */
  levels?: { value: string; count: number }[]
}

export interface StatTest {
  id: string
  kind: 'pearson' | 'welch-t' | 'anova' | 'chi-square' | 'linear-regression'
  label: string
  variables: string[]
  statistic: number
  /** 统计量名称，如 r / t / F / χ² / β */
  statisticName: string
  df?: number | [number, number]
  p: number
  effect?: { name: string; value: number }
  n: number
  note?: string
}

export interface ChartSpec {
  id: string
  type: 'histogram' | 'bar' | 'scatter' | 'box'
  title: string
  xLabel: string
  yLabel: string
  /** histogram/bar：{label,value}；scatter：{x,y}；box：{label,min,q1,median,q3,max} */
  data: Array<Record<string, number | string>>
  /** Python 后端（matplotlib）生成的 PNG（base64）；Word 导出优先使用 */
  png?: string
}

export interface AnalysisDataset {
  name: string
  rows: number
  columns: ColumnSummary[]
}

export interface AnalysisResult {
  engine: 'builtin' | 'python'
  datasets: AnalysisDataset[]
  tests: StatTest[]
  charts: ChartSpec[]
  /** 模型根据统计结果写的解读（只能引用上面的数字） */
  narrative: string
  warnings: string[]
}

export interface PlanReview {
  novelty: number
  feasibility: number
  evidence: number
  risk: number
  comment: string
}

export interface ResearchPlan {
  ideaId: string
  title: string
  hypotheses: string[]
  methods: string
  data: string
  risks: string[]
  timeline: string
  expectedOutcomes: string
  review?: PlanReview
  analysis?: AnalysisResult
}

export interface ManuscriptSection {
  id: string
  heading: string
  /** Markdown；引用写作 [@citeKey] */
  content: string
}

export interface Manuscript {
  type: ManuscriptType
  title: string
  abstract: string
  sections: ManuscriptSection[]
  style: CitationStyle
  /** 用户编辑过的章节 ID（重写时保留） */
  editedSections?: string[]
}

export type CitationStatus = 'verified' | 'suspicious' | 'hallucinated' | 'skipped'

export type LayerOutcome = 'pass' | 'fail' | 'skip' | 'error'

export interface CitationCheck {
  paperId: string
  citeKey: string
  title: string
  layers: {
    /** L1：标识符存在（arXiv ID / DOI 格式与登记） */
    id: LayerOutcome
    /** L2：DOI 能在 Crossref / DataCite 解析 */
    doi: LayerOutcome
    /** L3：标题在 Semantic Scholar / OpenAlex 能对上 */
    title: LayerOutcome
    /** L4：文献内容支撑引用它的句子 */
    support: LayerOutcome
  }
  titleSimilarity?: number
  matchedTitle?: string
  status: CitationStatus
  action: 'kept' | 'flagged' | 'removed'
  detail: string
}

export type ClaimSupport = 'supported' | 'partial' | 'unsupported' | 'unverified'

export interface ResearchClaim {
  id: string
  sectionId: string
  /** 句子原文（去掉引用标记） */
  text: string
  citeKeys: string[]
  support: ClaimSupport
  /** 支撑该句子的来源原文片段 */
  excerpt?: string
  excerptPaperId?: string
  note?: string
  /** 质检代理改写过 */
  rewritten?: boolean
}

export type SentinelKind = 'unsupported-number' | 'unknown-citation' | 'unsupported-claim' | 'drift' | 'loop' | 'budget' | 'stall' | 'source-down'

export interface SentinelFinding {
  id: string
  kind: SentinelKind
  severity: 'info' | 'warn' | 'error'
  message: string
  stage?: ResearchStageId
  sectionId?: string
  /** 已处理方式 */
  resolution?: 'rewritten' | 'flagged' | 'removed' | 'paused' | 'ignored'
  at: number
}

export interface VerificationReport {
  checks: CitationCheck[]
  claims: ResearchClaim[]
  findings: SentinelFinding[]
  summary: {
    citations: number
    verified: number
    suspicious: number
    removed: number
    claims: number
    supported: number
    flaggedClaims: number
  }
  at: number
}

/** 知识库 6 类：文献、发现、问题、决策、笔记、草稿 */
export type KbCategory = 'literature' | 'findings' | 'questions' | 'decisions' | 'notes' | 'drafts'

export const KB_CATEGORY_LABEL: Record<KbCategory, string> = {
  literature: '文献',
  findings: '发现',
  questions: '问题',
  decisions: '决策',
  notes: '笔记',
  drafts: '草稿',
}

export interface KbEntry {
  id: string
  category: KbCategory
  title: string
  body: string
  refs?: string[]
  stage?: ResearchStageId
  createdAt: number
  updatedAt: number
}

export type ArtifactKind = 'scope' | 'synthesis' | 'plan' | 'manuscript' | 'verification'

export interface ArtifactVersionMeta {
  kind: ArtifactKind
  version: number
  branchId?: string
  label: string
  createdAt: number
  /** 由谁产生：pipeline / 用户编辑 / 撤回 */
  origin: 'pipeline' | 'user' | 'restore'
}

export interface ResearchBranch {
  id: string
  name: string
  ideaId: string
  status: 'pending' | 'running' | 'done' | 'failed'
  error?: string
  /** 方案版本号（artifact plan） */
  planVersion?: number
  review?: PlanReview
}

export interface StageState {
  status: ResearchStageStatus
  startedAt?: number
  finishedAt?: number
  decision?: StageDecision
  decisionReason?: string
  refineRounds: number
  summary?: string
  error?: string
}

export type ResearchGateKind = 'scope' | 'idea' | 'plan' | 'manuscript' | 'budget'

export interface ResearchGate {
  stage: ResearchStageId
  kind: ResearchGateKind
  title: string
  message: string
  createdAt: number
}

export interface ResearchAttachment {
  id: string
  name: string
  /** 项目目录内的相对路径 */
  path: string
  kind: 'paper' | 'data' | 'other'
  size: number
  mediaType: string
}

export interface ResearchUsage {
  tokens: number
  llmCalls: number
  apiCalls: number
  webSearches: number
  subagents: number
}

export type ResearchProjectStatus = 'idle' | 'running' | 'waiting' | 'done' | 'failed' | 'stopped'

export interface ResearchProject {
  id: string
  title: string
  topic: string
  runMode: ResearchRunMode
  manuscriptType: ManuscriptType
  citationStyle: CitationStyle
  status: ResearchProjectStatus
  currentStage: ResearchStageId
  stages: Record<ResearchStageId, StageState>
  gate: ResearchGate | null
  attachments: ResearchAttachment[]
  usage: ResearchUsage
  /** 项目级 token 上限（创建时取设置的预算，可在预算关口追加） */
  budgetTokens: number
  branches: ResearchBranch[]
  activeBranchId?: string
  /** 选中的研究想法（综述关口） */
  selectedIdeaIds: string[]
  model?: ResearchModelRef
  error?: string
  createdAt: number
  updatedAt: number
}

export interface ResearchProjectSummary {
  id: string
  title: string
  topic: string
  status: ResearchProjectStatus
  currentStage: ResearchStageId
  runMode: ResearchRunMode
  papers: number
  updatedAt: number
  createdAt: number
}

export type ResearchMessageRole = 'user' | 'assistant' | 'system' | 'gate' | 'decision' | 'error'

export interface ResearchMessage {
  id: string
  role: ResearchMessageRole
  text: string
  stage?: ResearchStageId
  createdAt: number
  /** 决策卡片 / 关口卡片的附加信息 */
  decision?: StageDecision
}

export type SubagentTaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled'

export interface ResearchSubagentTaskView {
  id: string
  title: string
  status: SubagentTaskStatus
  preview?: string
  error?: string
  tokens?: number
  /** 质检打回次数 */
  retries?: number
}

export interface SubagentRunView {
  runId: string
  stage: ResearchStageId
  label: string
  /** 由哪个子 Agent 系统执行：本模块内置并发池 / android.8 子代理蜂群 */
  engine: string
  total: number
  queued: number
  running: number
  done: number
  failed: number
  tokens: number
  startedAt: number
  finishedAt?: number
  tasks: ResearchSubagentTaskView[]
}

export interface SourceHealth {
  source: LiteratureSourceId
  state: 'ok' | 'degraded' | 'down' | 'disabled'
  failures: number
  lastError?: string
  /** 熔断恢复时间 */
  retryAt?: number
  calls: number
}

/** 内核推送给界面的事件（research:event） */
export type ResearchEvent =
  | { type: 'project'; project: ResearchProject }
  | { type: 'message'; projectId: string; message: ResearchMessage }
  | { type: 'subagents'; projectId: string; run: SubagentRunView }
  | { type: 'papers'; projectId: string; count: number }
  | { type: 'sources'; projectId: string; health: SourceHealth[] }
  | { type: 'artifact'; projectId: string; kind: ArtifactKind; version: number; branchId?: string }
  | { type: 'progress'; projectId: string; stage: ResearchStageId; text: string }

export interface ResearchExportResult {
  format: 'docx' | 'pdf' | 'md' | 'tex'
  /** 导出文件绝对路径（tex 为 .zip，内含 .tex 与 .bib） */
  path: string
  name: string
  size: number
  files?: string[]
}

export interface CreateResearchProjectInput {
  topic: string
  title?: string
  runMode?: ResearchRunMode
  manuscriptType?: ManuscriptType
  citationStyle?: CitationStyle
  model?: ResearchModelRef
  attachments?: { filename: string; mediaType: string; data: string }[]
  /** 创建后立即开始 */
  start?: boolean
}
