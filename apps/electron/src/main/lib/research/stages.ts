/**
 * 六个阶段的具体工作（被 engine.ts 编排）。每个函数只做本阶段的事并返回结果，
 * 不处理关口 / 决策 / 持久化之外的流程控制。
 */
import type {
  AnalysisResult, Manuscript, ManuscriptSection, ManuscriptType, Paper, PaperCard, PlanReview, ResearchClaim, ResearchIdea, ResearchPlan,
  ResearchStageId, ScopeResult, SentinelFinding, SynthesisResult, LiteratureSourceId,
} from '@proma/shared'
import { MANUSCRIPT_TYPE_LABEL } from '@proma/shared'
import type { HiveTask, ResearchHive } from './hive'
import { arr, completeJson, num, obj, str, strs, type ResearchLlm } from './llm'
import { dedupPapers, preScore, searchAll, type LiteratureClients, type SourceRunResult } from './literature'
import { CITE_RE, parseCiteKeys } from './citation-style'
import type { RawPaper } from './sources/common'
import { hasCjk, normalizeArxivId, normalizeDoi } from './text'

export interface StageCtx {
  llm: ResearchLlm
  hive: ResearchHive
  signal: AbortSignal
  topic: string
  /** 用户在对话里补充的要求、关口反馈 */
  guidance: string[]
  concurrency: number
  progress: (text: string) => void
}

const LANG = '使用与研究题目相同的语言输出（题目是中文就用中文；检索式用英文为主，必要时加中文）。'
const guidanceBlock = (g: string[]): string => (g.length ? `\n\n用户补充的要求（必须遵守）：\n${g.map((x) => `- ${x}`).join('\n')}` : '')
const uid = (p: string, i: number): string => `${p}${i + 1}`

// ======================= 1. 界定问题 =======================
export async function runScoping(ctx: StageCtx, previous?: ScopeResult): Promise<ScopeResult> {
  const prompt = `研究题目 / 想法：${ctx.topic}${guidanceBlock(ctx.guidance)}
${previous ? `\n上一版界定（需要按用户要求修改）：${JSON.stringify(previous)}` : ''}
请把它界定成可检索、可研究的问题。${LANG}
输出 JSON：{"title":"简短课题名","questions":["2-5 个具体研究问题"],"scope":"范围说明（时间、对象、方法边界）","keywords":["5-10 个关键词"],"queries":["4-8 条学术数据库检索式，英文为主"],"exclusions":["不纳入的方向"]}`
  const { value } = await completeJson(ctx.llm, { system: '你是资深科研方法学顾问。', prompt, stage: 'scoping', signal: ctx.signal }, (v) => {
    const o = obj(v)
    const questions = strs(o.questions).slice(0, 6)
    const queries = strs(o.queries).slice(0, 10)
    if (!questions.length || !queries.length) throw new Error('缺少研究问题或检索式')
    return { title: str(o.title) || ctx.topic.slice(0, 40), questions: questions.map((text, i) => ({ id: uid('q', i), text })), scope: str(o.scope), keywords: strs(o.keywords).slice(0, 12), queries, exclusions: strs(o.exclusions) } satisfies ScopeResult
  })
  return value
}

// ======================= 2. 文献检索 =======================
export interface LiteratureOutcome { papers: Paper[]; runs: SourceRunResult[]; added: number; screened: number; included: number; carded: number }

export async function runLiterature(ctx: StageCtx, deps: { clients: LiteratureClients; sources: Record<LiteratureSourceId, boolean>; maxPapers: number }, scope: ScopeResult, existing: Paper[], extraQueries: string[] = []): Promise<LiteratureOutcome> {
  const queries = [...new Set([...scope.queries, ...extraQueries])]
  // ① 检索子 Agent：每条检索式一个子 Agent，查全部来源（含联网搜索），HTTP 层统一限速
  ctx.progress(`派出 ${queries.length} 个检索子 Agent`)
  const searchTasks: HiveTask<{ papers: RawPaper[]; runs: SourceRunResult[] }>[] = queries.map((q, i) => ({
    id: `search-${i}`, title: `检索：${q}`, kind: 'light', web: deps.sources.web,
    run: async (tctx) => {
      if (tctx.blackboard.has(`q:${q.toLowerCase()}`)) return { papers: [], runs: [] }
      tctx.blackboard.write(`q:${q.toLowerCase()}`, '1')
      return searchAll(deps.clients, q, deps.sources, 25, tctx.signal)
    },
    preview: (r) => `${r.papers.length} 篇候选；${r.runs.filter((x) => x.error).map((x) => `${x.source} 失败`).join('、') || '全部来源正常'}`,
  }))
  const sr = await ctx.hive.map(searchTasks, { stage: 'literature', label: '文献检索', concurrency: Math.min(ctx.concurrency, 16), signal: ctx.signal })
  const raws = sr.flatMap((r) => r.value?.papers ?? [])
  const runs = sr.flatMap((r) => r.value?.runs ?? [])
  const d = dedupPapers(existing, raws)
  let papers = d.papers
  ctx.progress(`去重后共 ${papers.length} 篇（新增 ${d.added}，合并重复 ${d.merged}）`)

  // ② 相关度筛选：预排序后取前若干篇交给筛选子 Agent（每个看 8 篇摘要）
  const kw = [...scope.keywords, ...scope.questions.map((q) => q.text)]
  const pending = papers.filter((p) => p.screen === 'pending').map((p) => ({ p, s: preScore(p, kw) })).sort((a, b) => b.s - a.s)
  const toScreen = pending.slice(0, Math.max(deps.maxPapers * 3, 24)).map((x) => x.p)
  for (const x of pending.slice(toScreen.length)) { x.p.screen = 'excluded'; x.p.screenReason = '相关度预排序靠后'; x.p.relevance = Number(x.s.toFixed(3)) }
  const batches: Paper[][] = []
  for (let i = 0; i < toScreen.length; i += 8) batches.push(toScreen.slice(i, i + 8))
  const screenTasks: HiveTask<{ id: string; relevance: number; include: boolean; reason: string }[]>[] = batches.map((b, i) => ({
    id: `screen-${i}`, title: `筛选第 ${i + 1} 组（${b.length} 篇）`, kind: 'light',
    run: async (tctx) => (await completeJson(tctx.llm, {
      stage: 'literature', signal: tctx.signal, system: '你是系统综述的文献筛选员，只依据题目与摘要判断。',
      prompt: `课题：${scope.title}\n研究问题：${scope.questions.map((q) => q.text).join('；')}\n不纳入：${scope.exclusions.join('；') || '无'}\n\n逐篇给出相关度 0-10 与是否纳入。输出 JSON：{"items":[{"id":"…","relevance":7,"include":true,"reason":"一句话"}]}\n\n${b.map((p) => `[${p.id}] ${p.title} (${p.year ?? '?'})\n${(p.abstract ?? '（无摘要）').slice(0, 900)}`).join('\n\n')}`,
    }, (v) => arr(obj(v).items ?? v).map((x) => { const o = obj(x); return { id: str(o.id), relevance: num(o.relevance, 0, 0, 10), include: o.include === true || o.include === 'true', reason: str(o.reason) } }))).value,
    preview: (r) => `纳入 ${r.filter((x) => x.include).length}/${r.length}`,
  }))
  ctx.progress(`派出 ${screenTasks.length} 个筛选子 Agent`)
  const scr = await ctx.hive.map(screenTasks, { stage: 'literature', label: '相关度筛选', concurrency: ctx.concurrency, signal: ctx.signal })
  const verdict = new Map(scr.flatMap((r) => r.value ?? []).map((v) => [v.id, v]))
  for (const p of toScreen) {
    const v = verdict.get(p.id)
    if (!v) { p.relevance = Number(preScore(p, kw).toFixed(3)); p.screen = 'pending'; continue }
    p.relevance = v.relevance / 10
    p.screen = v.include && v.relevance >= 5 ? 'included' : 'excluded'
    p.screenReason = v.reason
  }
  // 筛选子 Agent 失败的批次：按预排序分保守纳入前几篇，避免整批丢失
  const unscreened = toScreen.filter((p) => p.screen === 'pending').sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0))
  unscreened.forEach((p, i) => { p.screen = i < 3 && (p.relevance ?? 0) > 0.3 ? 'included' : 'excluded'; p.screenReason = '筛选子 Agent 失败，按关键词相关度判断' })
  // 控制上限：按相关度、引用数保留 maxPapers
  const included = papers.filter((p) => p.screen === 'included').sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0) || (b.citationCount ?? 0) - (a.citationCount ?? 0))
  for (const p of included.slice(deps.maxPapers)) { p.screen = 'excluded'; p.screenReason = '超过纳入上限' }

  // ③ 论文卡片：每个子 Agent 读 1 篇（摘要），写要点 / 方法 / 发现 / 局限
  const needCard = papers.filter((p) => p.screen === 'included' && !p.card)
  const cardTasks: HiveTask<PaperCard>[] = needCard.map((p) => ({
    id: `card-${p.id}`, title: `读：${p.title.slice(0, 60)}`, kind: 'light',
    run: async (tctx) => (await completeJson(tctx.llm, {
      stage: 'literature', signal: tctx.signal, system: '你是严谨的论文阅读助手。只依据给出的文本，不要编造文中没有的数字或结论；信息不足就写「摘要未说明」。',
      prompt: `${tctx.feedback ? `上一版卡片被质检打回：${tctx.feedback}\n请据此修正。\n\n` : ''}课题：${scope.title}\n论文：${p.title}（${p.authors.slice(0, 3).join(', ')}${p.year ? `，${p.year}` : ''}）\n文本：${(p.abstract ?? '（无摘要，只有标题）').slice(0, 3000)}\n\n${LANG}输出 JSON：{"keyPoints":["2-4 条要点"],"method":"方法","findings":"主要发现（保留原文数字）","limitations":"局限","relevanceNote":"与本课题的关系"}`,
    }, (v) => { const o = obj(v); return { keyPoints: strs(o.keyPoints).slice(0, 5), method: str(o.method), findings: str(o.findings), limitations: str(o.limitations), relevanceNote: str(o.relevanceNote), basis: p.abstract ? 'abstract' : 'title' } satisfies PaperCard })).value,
    preview: (c) => c.findings,
    qa: {
      brief: `为论文「${p.title}」写阅读卡片，只依据这段文本：\n${(p.abstract ?? '（无摘要，只有标题）').slice(0, 1500)}`,
      summarize: (c) => ({ conclusion: c.findings, evidence: [...c.keyPoints, `方法：${c.method}`, `局限：${c.limitations}`], sources: [p.doi ? `doi:${p.doi}` : p.title] }),
    },
  }))
  if (cardTasks.length) ctx.progress(`派出 ${cardTasks.length} 个读论文子 Agent`)
  const cr = await ctx.hive.map(cardTasks, { stage: 'literature', label: '论文卡片', concurrency: ctx.concurrency, signal: ctx.signal })
  let carded = 0
  cr.forEach((r, i) => { if (r.value) { needCard[i]!.card = r.value; carded++ } })
  papers = papers.map((p) => ({ ...p }))
  return { papers, runs, added: d.added, screened: toScreen.length, included: papers.filter((p) => p.screen === 'included').length, carded }
}

/** 检索结果不够时：让模型给出更宽 / 换角度的检索式（REFINE） */
export async function broadenQueries(ctx: StageCtx, scope: ScopeResult, included: number): Promise<string[]> {
  const { value } = await completeJson(ctx.llm, { stage: 'literature', signal: ctx.signal, prompt: `课题：${scope.title}\n已用检索式：${scope.queries.join(' | ')}\n只找到 ${included} 篇相关文献。请给出 4-6 条更宽泛或换角度（同义词、上位概念、相关方法）的英文检索式。输出 JSON：{"queries":["…"]}` }, (v) => { const q = strs(obj(v).queries); if (!q.length) throw new Error('没有检索式'); return q })
  return value.filter((q) => !scope.queries.includes(q)).slice(0, 6)
}

/** 用户附加的论文（已提取文本）→ 文献库条目 */
export async function ingestAttachedPaper(ctx: StageCtx, name: string, text: string): Promise<RawPaper & { card?: PaperCard }> {
  const { value } = await completeJson(ctx.llm, { stage: 'literature', signal: ctx.signal, system: '只依据给出的文本提取信息。', prompt: `从这篇论文开头提取元数据与卡片。${LANG}\n输出 JSON：{"title":"","authors":[],"year":2020,"doi":"","arxivId":"","abstract":"","keyPoints":[],"method":"","findings":"","limitations":"","relevanceNote":""}\n\n文件：${name}\n${text.slice(0, 6000)}` }, (v) => obj(v))
  return {
    source: 'web', title: str(value.title) || name.replace(/\.[^.]+$/, ''), authors: strs(value.authors), year: num(value.year, NaN) || undefined,
    doi: normalizeDoi(str(value.doi)), arxivId: normalizeArxivId(str(value.arxivId)), abstract: str(value.abstract) || text.slice(0, 1200),
    card: { keyPoints: strs(value.keyPoints), method: str(value.method), findings: str(value.findings), limitations: str(value.limitations), relevanceNote: str(value.relevanceNote), basis: 'fulltext' },
  }
}

// ======================= 3. 综述与空白 =======================
export function paperDigest(p: Paper): string {
  const c = p.card
  return `[@${p.citeKey}] ${p.title}（${p.authors[0] ?? '佚名'}${p.authors.length > 1 ? ' 等' : ''}，${p.year ?? 'n.d.'}）${c ? `\n  要点：${c.keyPoints.join('；')}\n  方法：${c.method}\n  发现：${c.findings}\n  局限：${c.limitations}` : `\n  摘要：${(p.abstract ?? '').slice(0, 400)}`}`
}

export async function runSynthesis(ctx: StageCtx, scope: ScopeResult, papers: Paper[], previous?: SynthesisResult): Promise<SynthesisResult> {
  const inc = papers.filter((p) => p.screen === 'included')
  const idByKey = new Map(inc.map((p) => [p.citeKey, p.id]))
  // 分层汇总：文献多时先分组（每组 12 篇）各写一份小结，再合成
  let material = inc.map(paperDigest).join('\n')
  if (inc.length > 24) {
    const groups: Paper[][] = []
    for (let i = 0; i < inc.length; i += 12) groups.push(inc.slice(i, i + 12))
    ctx.progress(`文献较多，分 ${groups.length} 组先做小结`)
    const res = await ctx.hive.map(groups.map((g, i) => ({
      id: `sum-${i}`, title: `第 ${i + 1} 组小结`, kind: 'light' as const,
      run: async (tctx) => (await tctx.llm.complete({ stage: 'synthesis', signal: tctx.signal, prompt: `课题：${scope.title}\n把下面这组文献按主题归纳要点、分歧与局限。必须用 [@key] 标注出处，不要引入列表外的文献。${LANG}\n\n${g.map(paperDigest).join('\n')}` })).text,
      preview: (t: string) => t.slice(0, 120),
    })), { stage: 'synthesis', label: '分组小结', concurrency: ctx.concurrency, signal: ctx.signal })
    material = res.map((r, i) => r.value ?? groups[i]!.map(paperDigest).join('\n')).join('\n\n---\n\n')
  }
  const prompt = `课题：${scope.title}\n研究问题：${scope.questions.map((q) => `${q.id}. ${q.text}`).join('；')}${guidanceBlock(ctx.guidance)}
${previous ? `\n上一版综述（按用户要求修改）：${JSON.stringify({ gaps: previous.gaps, ideas: previous.ideas })}` : ''}
根据下面的文献材料做主题归纳，说明领域现状、各方分歧，找出研究空白，并提出 3-5 个研究想法。只能引用材料中的 citeKey。${LANG}
输出 JSON：{"themes":[{"name":"","summary":"含 [@key] 引用","citeKeys":[""]}],"stateOfField":"含 [@key] 引用的一段话","disagreements":[{"topic":"","positions":[{"claim":"","citeKeys":[""]}]}],"gaps":[{"text":"","citeKeys":[""]}],"ideas":[{"title":"","rationale":"","gaps":[1],"novelty":4,"feasibility":3}]}

材料：
${material}`
  const { value } = await completeJson(ctx.llm, { system: '你是领域综述专家，结论必须有文献依据。', prompt, stage: 'synthesis', signal: ctx.signal }, (v) => {
    const o = obj(v)
    const ids = (x: unknown): string[] => strs(x).map((k) => idByKey.get(k.replace(/^@/, ''))).filter((x): x is string => !!x)
    const gaps = arr(o.gaps).map((g, i) => { const go = obj(g); return { id: uid('g', i), text: str(go.text) || str(g), paperIds: ids(go.citeKeys) } }).filter((g) => g.text)
    const ideas: ResearchIdea[] = arr(o.ideas).map((x, i) => { const io = obj(x); return { id: uid('i', i), title: str(io.title), rationale: str(io.rationale), gapIds: arr(io.gaps).map((n) => `g${num(n, 0)}`).filter((g) => gaps.some((x) => x.id === g)), novelty: num(io.novelty, 3, 1, 5), feasibility: num(io.feasibility, 3, 1, 5) } }).filter((x) => x.title)
    return {
      themes: arr(o.themes).map((t, i) => { const to = obj(t); return { id: uid('t', i), name: str(to.name), summary: str(to.summary), paperIds: ids(to.citeKeys) } }).filter((t) => t.name),
      stateOfField: str(o.stateOfField),
      disagreements: arr(o.disagreements).map((d) => { const dd = obj(d); return { topic: str(dd.topic), positions: arr(dd.positions).map((p) => ({ claim: str(obj(p).claim), paperIds: ids(obj(p).citeKeys) })) } }).filter((d) => d.topic),
      gaps, ideas,
    } satisfies SynthesisResult
  })
  return value
}

// ======================= 4. 方案与小型分析 =======================
export async function runPlanForIdea(llm: ResearchLlm, signal: AbortSignal, topic: string, scope: ScopeResult, syn: SynthesisResult, idea: ResearchIdea, guidance: string[], dataNote: string): Promise<ResearchPlan> {
  const gaps = syn.gaps.filter((g) => idea.gapIds.includes(g.id)).map((g) => g.text)
  const { value } = await completeJson(llm, { stage: 'plan', signal, system: '你是严谨的研究设计专家。', prompt: `课题：${scope.title}（${topic}）\n选定想法：${idea.title} —— ${idea.rationale}\n针对的空白：${gaps.join('；') || '见想法说明'}\n领域现状：${syn.stateOfField.slice(0, 1500)}\n${dataNote}${guidanceBlock(guidance)}\n写一份可执行的研究方案。${LANG}\n输出 JSON：{"title":"","hypotheses":["可检验的假设"],"methods":"研究方法与设计","data":"需要的数据与来源","risks":["风险与应对"],"timeline":"阶段安排","expectedOutcomes":"预期成果"}` }, (v) => {
    const o = obj(v)
    const hypotheses = strs(o.hypotheses)
    if (!hypotheses.length) throw new Error('方案缺少假设')
    return { ideaId: idea.id, title: str(o.title) || idea.title, hypotheses, methods: str(o.methods), data: str(o.data), risks: strs(o.risks), timeline: str(o.timeline), expectedOutcomes: str(o.expectedOutcomes) } satisfies ResearchPlan
  })
  return value
}

export async function reviewPlan(llm: ResearchLlm, signal: AbortSignal, plan: ResearchPlan): Promise<PlanReview> {
  const { value } = await completeJson(llm, { stage: 'plan', role: 'reviewer', signal, system: '你是挑剔的基金评审专家。', prompt: `给这份研究方案打分（1-5）并写一句评语。输出 JSON：{"novelty":3,"feasibility":3,"evidence":3,"risk":3,"comment":""}（risk 越高越危险）\n\n${JSON.stringify(plan)}` }, (v) => { const o = obj(v); return { novelty: num(o.novelty, 3, 1, 5), feasibility: num(o.feasibility, 3, 1, 5), evidence: num(o.evidence, 3, 1, 5), risk: num(o.risk, 3, 1, 5), comment: str(o.comment) } })
  return value
}

export const planScore = (r?: PlanReview): number => (r ? r.novelty + r.feasibility * 1.2 + r.evidence - r.risk * 0.6 : 0)

/** 统计解读：只能使用给出的数字 */
export async function narrateAnalysis(llm: ResearchLlm, signal: AbortSignal, plan: ResearchPlan, a: Omit<AnalysisResult, 'narrative'>): Promise<string> {
  if (!a.tests.length && !a.datasets.length) return ''
  const r = await llm.complete({ stage: 'plan', signal, system: '你是统计顾问。只能使用给出的统计结果中的数字，不要编造任何数字；p 值、效应量照抄。相关不等于因果。', prompt: `研究方案：${plan.title}\n假设：${plan.hypotheses.join('；')}\n统计结果：${JSON.stringify({ datasets: a.datasets.map((d) => ({ name: d.name, rows: d.rows, columns: d.columns.map((c) => ({ name: c.name, kind: c.kind, mean: c.mean, sd: c.sd, n: c.n })) })), tests: a.tests })}\n用 2-4 段话解读这些结果与假设的关系，并说明局限。${LANG}` })
  return r.text.trim()
}

// ======================= 5. 写作 =======================
const OUTLINE: Record<ManuscriptType, string[]> = {
  review: ['引言', '研究现状', '主要争议与分歧', '研究空白与未来方向', '结论'],
  proposal: ['研究背景与意义', '国内外研究现状', '研究问题与假设', '研究方法与技术路线', '数据与分析计划', '风险与应对', '预期成果'],
  paper: ['引言', '相关工作', '研究方法', '结果', '讨论', '结论'],
}

export interface ExtraReference { key: string; title: string; authors: string[]; year?: number; doi?: string; arxivId?: string }

export interface WritingOutcome { manuscript: Manuscript; extraRefs: ExtraReference[] }

export async function runWriting(ctx: StageCtx, opts: { type: ManuscriptType; style: Manuscript['style']; scope: ScopeResult; syn: SynthesisResult; plan?: ResearchPlan; papers: Paper[]; previous?: Manuscript; rewriteSections?: Map<string, string> }): Promise<WritingOutcome> {
  const inc = opts.papers.filter((p) => p.screen === 'included')
  const lib = inc.map(paperDigest).join('\n')
  const en = !hasCjk(ctx.topic)
  const headings = en ? { review: ['Introduction', 'State of the Art', 'Debates and Disagreements', 'Gaps and Future Directions', 'Conclusion'], proposal: ['Background and Significance', 'Literature Review', 'Research Questions and Hypotheses', 'Methods', 'Data and Analysis Plan', 'Risks and Mitigation', 'Expected Outcomes'], paper: ['Introduction', 'Related Work', 'Methods', 'Results', 'Discussion', 'Conclusion'] }[opts.type] : OUTLINE[opts.type]
  const context = `课题：${opts.scope.title}\n研究问题：${opts.scope.questions.map((q) => q.text).join('；')}\n领域现状：${opts.syn.stateOfField}\n主题：${opts.syn.themes.map((t) => `${t.name}：${t.summary}`).join('\n')}\n分歧：${opts.syn.disagreements.map((d) => `${d.topic}：${d.positions.map((p) => p.claim).join(' / ')}`).join('\n')}\n空白：${opts.syn.gaps.map((g) => g.text).join('；')}${opts.plan ? `\n研究方案：${JSON.stringify({ title: opts.plan.title, hypotheses: opts.plan.hypotheses, methods: opts.plan.methods, data: opts.plan.data, risks: opts.plan.risks, expectedOutcomes: opts.plan.expectedOutcomes })}${opts.plan.analysis ? `\n数据分析结果（只能使用这里的数字）：${JSON.stringify(opts.plan.analysis.tests)}\n解读：${opts.plan.analysis.narrative}` : ''}` : ''}${guidanceBlock(ctx.guidance)}`
  const keep = new Set(opts.previous?.editedSections ?? [])
  const prevById = new Map((opts.previous?.sections ?? []).map((s) => [s.id, s]))
  const tasks: HiveTask<{ content: string; extra: ExtraReference[]; kept?: boolean }>[] = headings.map((h, i) => ({
    id: `sec-${i}`, title: `写：${h}`, kind: 'light',
    run: async (tctx) => {
      const sid = `s${i + 1}`
      const prev = prevById.get(sid)
      // 手改过的节保留；质检返工（rewriteSections）时只重写被点名的节，其余沿用上一版——
      // 否则未点名的节会以完全相同的请求再写一遍，既浪费 token，又会被看门狗判成原地打转
      if (prev && !opts.rewriteSections?.has(sid) && (keep.has(sid) || (opts.rewriteSections && opts.rewriteSections.size > 0))) return { content: prev.content, extra: [], kept: true }
      const fix = [opts.rewriteSections?.get(sid), tctx.feedback && `质检意见：${tctx.feedback}`].filter(Boolean).join('\n') || undefined
      const { value } = await completeJson(tctx.llm, {
        stage: 'writing', signal: tctx.signal,
        system: `你在写一篇${MANUSCRIPT_TYPE_LABEL[opts.type]}的一个章节。每一个事实性陈述都必须在句末用 [@citeKey] 标注出处（可多个：[@a; @b]），citeKey 只能来自文献库。没有出处的数字一律不要写。不要写章节标题本身。`,
        prompt: `${context}\n\n文献库（只能引用这些）：\n${lib}\n\n${fix ? `这一节之前的版本有问题，需要重写：\n${fix}\n\n` : ''}请写「${h}」这一节（约 300-600 字），Markdown 段落。${LANG}\n如果你确信某篇不在文献库里的经典文献必须引用，可以放进 extraReferences（会被逐条核验，查不到就删除）。\n输出 JSON：{"content":"…","extraReferences":[{"key":"","title":"","authors":[],"year":2020,"doi":"","arxivId":""}]}`,
      }, (v) => { const o = obj(v); const content = str(o.content); if (content.length < 20) throw new Error('章节内容太短'); return { content, extra: arr(o.extraReferences).map((x) => { const r = obj(x); return { key: str(r.key).replace(/^@/, ''), title: str(r.title), authors: strs(r.authors), year: num(r.year, NaN) || undefined, doi: normalizeDoi(str(r.doi)), arxivId: normalizeArxivId(str(r.arxivId)) } }).filter((r) => r.key && r.title) } })
      return value
    },
    preview: (r) => r.content.slice(0, 100),
    qa: {
      brief: `写${MANUSCRIPT_TYPE_LABEL[opts.type]}的「${h}」一节；每个事实性陈述都要有文献库里的 [@citeKey]，不能有没有出处的数字或绝对化结论。文献库：\n${lib.slice(0, 4000)}`,
      summarize: (r) => r.kept ? null : ({ conclusion: r.content, evidence: [], sources: [...new Set([...r.content.matchAll(/@([\w:-]+)/g)].map((m) => m[1]!))] }),
    },
  }))
  ctx.progress(`派出 ${tasks.length} 个写作子 Agent（每节一个）`)
  const res = await ctx.hive.map(tasks, { stage: 'writing', label: '分节写作', concurrency: ctx.concurrency, signal: ctx.signal })
  const failed = res.filter((r) => !r.ok)
  if (failed.length === res.length) throw new Error(`写作全部失败：${failed[0]?.error ?? ''}`)
  const sections: ManuscriptSection[] = headings.map((h, i) => ({ id: `s${i + 1}`, heading: h, content: res[i]!.value?.content ?? prevById.get(`s${i + 1}`)?.content ?? (en ? '_(This section failed to generate; tap “Rewrite”.)_' : '_（这一节生成失败，可在文稿页点「重写」。）_') }))
  const abstract = (await ctx.llm.complete({ stage: 'writing', signal: ctx.signal, prompt: `为下面这篇${MANUSCRIPT_TYPE_LABEL[opts.type]}写一段 150-250 字的摘要，不加引用标记，不引入正文没有的数字。${LANG}\n\n${sections.map((s) => `## ${s.heading}\n${s.content}`).join('\n\n').slice(0, 9000)}` })).text.trim()
  return {
    manuscript: { type: opts.type, title: opts.scope.title, abstract, sections, style: opts.style, editedSections: opts.previous?.editedSections?.filter((id) => !opts.rewriteSections?.has(id)) },
    extraRefs: res.flatMap((r) => r.value?.extra ?? []),
  }
}

// ======================= 6. 核查：拆句 / 数字哨兵 =======================
/** 把文稿拆成「带引用或带数字的句子」 */
export function extractClaims(m: Manuscript): ResearchClaim[] {
  const out: ResearchClaim[] = []
  for (const s of m.sections) {
    const sentences = s.content.split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z\u4e00-\u9fff])|\n+/).map((x) => x.trim()).filter((x) => x.length > 6)
    sentences.forEach((sent, i) => {
      const keys = [...sent.matchAll(CITE_RE)].flatMap((mm) => parseCiteKeys(mm[1]!))
      const hasNumber = /\d+(\.\d+)?\s*(%|％|倍|万|亿|mm|kg|t|BLEU|RMSE)|\b\d{2,}(\.\d+)?\b/.test(sent.replace(CITE_RE, ''))
      if (!keys.length && !hasNumber) return
      out.push({ id: `${s.id}-c${i + 1}`, sectionId: s.id, text: sent, citeKeys: [...new Set(keys)], support: 'unverified' })
    })
  }
  return out
}

const NUM_RE = /[-+]?\d+(?:[.,]\d+)?/g

/** 数字哨兵：句子里的数字（去掉年份、引用）在引用文献 / 分析结果里找不到 → 疑似编造 */
export function findUnsupportedNumbers(claims: ResearchClaim[], papers: Map<string, Paper>, analysisText: string): { claim: ResearchClaim; numbers: string[] }[] {
  const out: { claim: ResearchClaim; numbers: string[] }[] = []
  for (const c of claims) {
    const text = c.text.replace(CITE_RE, '')
    const nums = (text.match(NUM_RE) ?? []).filter((n) => { const v = Number(n.replace(',', '.')); return !(Number.isInteger(v) && v >= 1900 && v <= 2100) && !(Number.isInteger(v) && v <= 10 && !text.includes(`${n}%`)) })
    if (!nums.length) continue
    const evidence = c.citeKeys.map((k) => papers.get(k)).filter(Boolean).map((p) => `${p!.abstract ?? ''} ${p!.card?.findings ?? ''} ${p!.card?.keyPoints.join(' ') ?? ''}`).join(' ') + ' ' + analysisText
    const missing = nums.filter((n) => !evidence.includes(n) && !evidence.includes(n.replace('.', ',')))
    if (missing.length) out.push({ claim: c, numbers: missing })
  }
  return out
}

/** 按核查结果修改文稿：删掉编造引用，替换质检改写过的句子 */
export function applyVerification(m: Manuscript, removedKeys: Set<string>, rewrites: Map<string, { from: string; to: string }>): Manuscript {
  const sections = m.sections.map((s) => {
    let content = s.content
    for (const [, r] of rewrites) if (content.includes(r.from)) content = content.replace(r.from, r.to)
    content = content.replace(CITE_RE, (all, g: string) => {
      const keys = parseCiteKeys(g).filter((k) => !removedKeys.has(k))
      return keys.length ? `[${keys.map((k) => `@${k}`).join('; ')}]` : ''
    }).replace(/[ \t]+([。，,.;；])/g, '$1')
    return { ...s, content }
  })
  return { ...m, sections }
}

export function sentinelForNumbers(items: { claim: ResearchClaim; numbers: string[] }[], stage: ResearchStageId): Omit<SentinelFinding, 'id' | 'at'>[] {
  return items.map((x) => ({ kind: 'unsupported-number', severity: 'warn', stage, sectionId: x.claim.sectionId, message: `数字 ${x.numbers.join('、')} 在引用文献与分析结果中找不到：「${x.claim.text.slice(0, 60)}」` }))
}
