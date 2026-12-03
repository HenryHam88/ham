/** 科研设置（~/.proma/research/settings.json；Semantic Scholar Key 加密保存） */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResearchSettings } from '@proma/shared'
import { writeJsonFileAtomic } from '../safe-file'

export const DEFAULT_RESEARCH_SETTINGS: ResearchSettings = {
  defaultRunMode: 'copilot',
  defaultManuscriptType: 'review',
  citationStyle: 'gbt7714',
  stageModels: {},
  sources: { openalex: true, semanticscholar: true, arxiv: true, crossref: true, web: true },
  budget: { maxTokens: 2_000_000, maxPapers: 40, maxSubagents: 16 },
  maxRefineRounds: 2,
}

interface Stored extends ResearchSettings { s2KeyEnc?: string }

export class ResearchSettingsStore {
  constructor(private readonly root: string, private readonly crypto: { enc: (s: string) => string; dec: (s?: string) => string }) {}
  private path(): string { return join(this.root, 'settings.json') }

  private read(): Stored {
    try {
      if (!existsSync(this.path())) return structuredClone(DEFAULT_RESEARCH_SETTINGS)
      const raw = JSON.parse(readFileSync(this.path(), 'utf8')) as Partial<Stored>
      return normalize(raw)
    } catch { return structuredClone(DEFAULT_RESEARCH_SETTINGS) }
  }

  get(): ResearchSettings {
    const s = this.read()
    const { s2KeyEnc, ...rest } = s
    return { ...rest, hasSemanticScholarKey: !!s2KeyEnc }
  }

  s2Key(): string | undefined { return this.crypto.dec(this.read().s2KeyEnc) || undefined }

  update(patch: Partial<ResearchSettings> & { semanticScholarKey?: string }): ResearchSettings {
    const cur = this.read()
    const { semanticScholarKey, hasSemanticScholarKey: _ignored, ...rest } = patch
    void _ignored
    const next: Stored = normalize({ ...cur, ...rest, sources: { ...cur.sources, ...(rest.sources ?? {}) }, budget: { ...cur.budget, ...(rest.budget ?? {}) }, stageModels: rest.stageModels ?? cur.stageModels })
    next.s2KeyEnc = cur.s2KeyEnc
    if (semanticScholarKey !== undefined) next.s2KeyEnc = semanticScholarKey.trim() ? this.crypto.enc(semanticScholarKey.trim()) : undefined
    writeJsonFileAtomic(this.path(), next as unknown as object)
    return this.get()
  }
}

export function normalize(raw: Partial<Stored>): Stored {
  const d = DEFAULT_RESEARCH_SETTINGS
  const clamp = (v: unknown, def: number, min: number, max: number): number => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def }
  return {
    defaultRunMode: raw.defaultRunMode === 'auto' ? 'auto' : 'copilot',
    defaultManuscriptType: raw.defaultManuscriptType === 'proposal' || raw.defaultManuscriptType === 'paper' ? raw.defaultManuscriptType : 'review',
    citationStyle: raw.citationStyle === 'apa' || raw.citationStyle === 'ieee' ? raw.citationStyle : 'gbt7714',
    defaultModel: raw.defaultModel?.channelId && raw.defaultModel.modelId ? raw.defaultModel : undefined,
    reviewerModel: raw.reviewerModel?.channelId && raw.reviewerModel.modelId ? raw.reviewerModel : undefined,
    stageModels: Object.fromEntries(Object.entries(raw.stageModels ?? {}).filter(([, v]) => v?.channelId && v.modelId)),
    sources: { ...d.sources, ...(raw.sources ?? {}) },
    budget: { maxTokens: clamp(raw.budget?.maxTokens, d.budget.maxTokens, 0, 1_000_000_000), maxPapers: clamp(raw.budget?.maxPapers, d.budget.maxPapers, 5, 300), maxSubagents: clamp(raw.budget?.maxSubagents, d.budget.maxSubagents, 1, 500) },
    contactEmail: raw.contactEmail && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw.contactEmail) ? raw.contactEmail : undefined,
    maxRefineRounds: clamp(raw.maxRefineRounds, d.maxRefineRounds, 0, 5),
    s2KeyEnc: raw.s2KeyEnc,
  }
}
