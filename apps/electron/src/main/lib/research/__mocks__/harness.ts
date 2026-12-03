import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResearchEvent, ResearchSettings } from '@proma/shared'
import { ResearchHttp } from '../http'
import { createLiteratureClients } from '../literature'
import { ResearchStore } from '../store'
import { ResearchEngine } from '../engine'
import { createMockState, MOCK_BASE, mockScholarResponse } from './mock-scholar'
import { mockResearchReply } from './mock-research-llm'
import { estimateTokens } from '../text'

export const TEST_SETTINGS: ResearchSettings = {
  defaultRunMode: 'auto', defaultManuscriptType: 'review', citationStyle: 'gbt7714', stageModels: {},
  sources: { openalex: true, semanticscholar: true, arxiv: true, crossref: true, web: false },
  budget: { maxTokens: 0, maxPapers: 12, maxSubagents: 8 }, maxRefineRounds: 1,
}

export function setup(over: Partial<ResearchSettings> = {}, scholarState = createMockState(), extra: { hiveFactory?: ConstructorParameters<typeof ResearchEngine>[0]['hiveFactory'] } = {}) {
  const store = new ResearchStore(mkdtempSync(join(tmpdir(), 'research-e2e-')))
  const http = new ResearchHttp({ fetchFn: async (u) => mockScholarResponse(u, scholarState), sleep: async () => {}, maxRetries: 0, intervals: { openalex: 0, semanticscholar: 0, arxiv: 0, crossref: 0, datacite: 0 } })
  const clients = createLiteratureClients(http, { base: MOCK_BASE('http://mock') })
  const events: ResearchEvent[] = []
  const llm = { complete: async (r: { system?: string; prompt: string }) => { const text = mockResearchReply(r.system ?? '', r.prompt); return { text, tokens: estimateTokens(r.prompt) + estimateTokens(text) } } }
  const settings = { ...TEST_SETTINGS, ...over }
  const engine = new ResearchEngine({ store, llm, clients, settings: () => settings, emit: (e) => events.push(e), hiveFactory: extra.hiveFactory, extractText: async () => 'Uncertainty quantification for agricultural yield models. Maria Garcia. 2021.' })
  return { store, engine, events, scholarState }
}

export async function waitIdle(engine: ResearchEngine, id: string, ms = 20000): Promise<void> {
  const t0 = Date.now()
  await new Promise((r) => setTimeout(r, 20))
  while (engine.isRunning(id)) { if (Date.now() - t0 > ms) throw new Error('超时'); await new Promise((r) => setTimeout(r, 20)) }
}

