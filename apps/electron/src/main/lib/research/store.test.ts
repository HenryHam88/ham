import { describe, expect, test } from 'bun:test'
import { mkdtempSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ResearchStore } from './store'

const mk = () => new ResearchStore(mkdtempSync(join(tmpdir(), 'research-store-')))
const base = { title: 'T', topic: '作物估产', runMode: 'copilot' as const, manuscriptType: 'review' as const, citationStyle: 'gbt7714' as const, budgetTokens: 1000 }

describe('科研项目存储', () => {
  test('创建 / 列表 / 删除', () => {
    const s = mk()
    const p = s.createProject(base)
    expect(p.stages.scoping.status).toBe('pending')
    expect(s.listProjects().map((x) => x.id)).toEqual([p.id])
    s.deleteProject(p.id)
    expect(s.listProjects()).toEqual([])
    expect(s.getProject(p.id)).toBeNull()
  })
  test('版本化产物：保存、读取、撤回不丢历史', () => {
    const s = mk(); const p = s.createProject(base)
    s.saveArtifact(p.id, 'manuscript', { v: 'A' }, { label: '初稿', origin: 'pipeline' })
    s.saveArtifact(p.id, 'manuscript', { v: 'B' }, { label: '修改', origin: 'user' })
    const r = s.restoreArtifact(p.id, 'manuscript', 1)
    expect(r.version).toBe(3)
    expect(s.getArtifact<{ v: string }>(p.id, 'manuscript')!.data.v).toBe('A')
    expect(s.listVersions(p.id, 'manuscript').map((m) => m.origin)).toEqual(['pipeline', 'user', 'restore'])
    s.saveArtifact(p.id, 'plan', { x: 1 }, { label: 'b', origin: 'pipeline', branchId: 'b1' })
    expect(s.getArtifact(p.id, 'plan')).toBeNull()
    expect(s.getArtifact(p.id, 'plan', undefined, 'b1')).not.toBeNull()
  })
  test('日志 JSONL 跳过半行；知识库增改删', () => {
    const s = mk(); const p = s.createProject(base)
    s.appendMessage(p.id, { role: 'system', text: 'a' })
    appendFileSync(join(s.dir(p.id), 'messages.jsonl'), '{"broken')
    expect(s.getMessages(p.id).length).toBe(1)
    const e = s.addKb(p.id, { category: 'notes', title: 'n', body: 'b' })
    s.updateKb(p.id, e.id, { body: 'c' })
    expect(s.getKb(p.id)[0]!.body).toBe('c')
    s.deleteKb(p.id, e.id)
    expect(s.getKb(p.id)).toEqual([])
  })
  test('路径越界与非法 ID 被拒绝', () => {
    const s = mk(); const p = s.createProject(base)
    expect(() => s.resolveInside(p.id, '../../etc/passwd')).toThrow()
    expect(() => s.dir('../x')).toThrow()
    const a = s.addAttachment(p.id, { filename: '../数据.csv', mediaType: 'text/csv', data: Buffer.from('a,b\n1,2') })
    expect(a.kind).toBe('data')
    expect(a.path.includes('..')).toBe(false)
  })
})
