import { describe, expect, test } from 'bun:test'
import {
  BACKUP_FORMAT, BackupError, KDF_ITERATIONS, OMITTED, applyBackup, buildBackup, parseBackup, previewBackup,
  type SecretReader,
} from './core'

// 模拟「本机安全存储」：enc(x) 表示本机密文；A、B 两台设备的密文互不相通
const deviceA = { enc: (p: string) => `A::${Buffer.from(p).toString('base64')}`, read: ((v) => (v.startsWith('A::') ? { plain: Buffer.from(v.slice(3), 'base64').toString(), prefix: '' } : v.startsWith('X::') ? 'failed' : null)) as SecretReader }
const deviceB = { enc: (p: string) => `B::${Buffer.from(p).toString('base64')}` }
const decB = (v: string): string => Buffer.from(v.slice(3), 'base64').toString()

function sourceFiles(): Record<string, Record<string, unknown>> {
  return {
    'channels.json': { version: 3, channels: [
      { id: 'ch-aaaaaa1', name: '河菊中转', provider: 'openai', baseUrl: 'https://relay.example/v1', apiKey: deviceA.enc('sk-relay-111'), models: [{ id: 'deepseek-flash', name: 'flash', enabled: true }], enabled: true },
      { id: 'ch-aaaaaa2', name: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com', apiKey: deviceA.enc('sk-ds-222'), models: [], enabled: false },
    ] },
    'web-services.json': { search: { provider: 'auto', services: [{ id: 'deepseek-1', kind: 'deepseek', name: '河菊搜索', key: deviceA.enc('sk-search-333'), enabled: true }] }, image: { channels: [], defaultModel: { channelId: 'ch-aaaaaa1', modelId: 'img' } }, toggles: { conv1: true } },
    'subagents.json': { enabled: true, maxConcurrency: 8 },
    'research/settings.json': { contactEmail: 'me@example.com', defaultModel: { channelId: 'ch-aaaaaa1', modelId: 'deepseek-flash' } },
    'settings.json': { themeMode: 'dark', agentChannelId: 'ch-aaaaaa1', agentModelId: 'deepseek-flash', notificationsEnabled: true, visionRelay: { enabled: true, channelId: 'ch-aaaaaa2', modelId: 'v' } },
    '@renderer': { selectedModel: { channelId: 'ch-aaaaaa1', modelId: 'deepseek-flash' } },
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const outFiles = (r: { files: Record<string, unknown> }): Record<string, Any> => r.files as Record<string, Any>
const cfg = (d: { config: Record<string, unknown> }): Record<string, Any> => d.config as Record<string, Any>

const build = (password: string | null, files = sourceFiles()) => buildBackup({ files, read: deviceA.read, password, appVersion: '1.0.0', platform: 'linux', iterations: 1000 })

describe('AI 配置备份', () => {
  test('导出：文件里没有明文 Key，元数据齐全', () => {
    const { doc, keyCount, sections } = build('correct horse')
    const text = JSON.stringify(doc)
    expect(doc.format).toBe(BACKUP_FORMAT)
    expect(doc.schemaVersion).toBe(1)
    expect(doc.appVersion).toBe('1.0.0')
    expect(doc.platform).toBe('linux')
    expect(keyCount).toBe(3)
    for (const k of ['sk-relay-111', 'sk-ds-222', 'sk-search-333']) expect(text).not.toContain(k)
    expect(text).not.toContain('A::')
    expect(doc.keys.kdf?.name).toBe('pbkdf2-sha256')
    expect(cfg(doc)['web-services.json'].toggles).toBeUndefined()
    expect(cfg(doc)['settings.json']).toEqual({ agentChannelId: 'ch-aaaaaa1', agentModelId: 'deepseek-flash', visionRelay: { enabled: true, channelId: 'ch-aaaaaa2', modelId: 'v' } })
    expect(sections).toContain('channels.json')
  })

  test('默认迭代次数足够高', () => { expect(KDF_ITERATIONS).toBeGreaterThanOrEqual(600_000) })

  test('导出 → 导入往返（跨设备：A 导出，B 导入，Key 用 B 的安全存储重新加密）', () => {
    const { doc } = build('correct horse')
    const parsed = parseBackup(JSON.stringify(doc))
    const r = applyBackup({ doc: parsed, current: {}, mode: 'merge', password: 'correct horse', encrypt: deviceB.enc })
    const chs = outFiles(r)['channels.json'].channels as Any[]
    expect(chs.map((c) => decB(c.apiKey))).toEqual(['sk-relay-111', 'sk-ds-222'])
    const svc = (outFiles(r)['web-services.json'].search as Any).services[0]
    expect(decB(svc.key)).toBe('sk-search-333')
    expect(r.keysImported).toBe(3)
    expect(r.failedKeys).toEqual([])
    expect(outFiles(r)['@renderer'].selectedModel).toEqual({ channelId: 'ch-aaaaaa1', modelId: 'deepseek-flash' })
  })

  test('合并：同名渠道覆盖、其他保留；引用改成本机 id；非 AI 设置不动', () => {
    const { doc } = build('pw123456')
    const current = {
      'channels.json': { version: 3, channels: [
        { id: 'local-111111', name: '河菊中转', provider: 'openai', baseUrl: 'https://old/v1', apiKey: deviceB.enc('old-key'), models: [], enabled: true },
        { id: 'local-222222', name: '本机自己的', provider: 'anthropic', baseUrl: 'x', apiKey: deviceB.enc('mine'), models: [], enabled: true },
      ] },
      'settings.json': { themeMode: 'light', agentChannelId: 'local-222222', markdownFontSize: 'lg' },
      'web-services.json': { search: { provider: 'auto', services: [] }, image: { channels: [] }, toggles: { keep: true } },
    }
    const r = applyBackup({ doc, current, mode: 'merge', password: 'pw123456', encrypt: deviceB.enc })
    const chs = outFiles(r)['channels.json'].channels as Any[]
    expect(chs.map((c) => c.name)).toEqual(['河菊中转', '本机自己的', 'DeepSeek'])
    expect(chs[0].id).toBe('local-111111')
    expect(chs[0].baseUrl).toBe('https://relay.example/v1')
    expect(decB(chs[0].apiKey)).toBe('sk-relay-111')
    expect(decB(chs[1].apiKey)).toBe('mine')
    // 引用跟着换成本机 id
    expect(outFiles(r)['settings.json'].agentChannelId).toBe('local-111111')
    expect((outFiles(r)['research/settings.json'].defaultModel as Any).channelId).toBe('local-111111')
    expect(outFiles(r)['@renderer'].selectedModel).toEqual({ channelId: 'local-111111', modelId: 'deepseek-flash' })
    // 非 AI 字段保留
    expect(outFiles(r)['settings.json'].themeMode).toBe('light')
    expect(outFiles(r)['settings.json'].markdownFontSize).toBe('lg')
    expect(outFiles(r)['web-services.json'].toggles).toEqual({ keep: true })
  })

  test('全部替换：不在备份里的渠道被移除，非 AI 设置仍保留', () => {
    const { doc } = build('pw123456')
    const current = {
      'channels.json': { version: 3, channels: [{ id: 'local-222222', name: '本机自己的', provider: 'anthropic', apiKey: deviceB.enc('mine'), models: [] }] },
      'settings.json': { themeMode: 'light', defaultChatThinkingLevel: 'high' },
    }
    const r = applyBackup({ doc, current, mode: 'replace', password: 'pw123456', encrypt: deviceB.enc })
    expect((outFiles(r)['channels.json'].channels as Any[]).map((c) => c.name)).toEqual(['河菊中转', 'DeepSeek'])
    expect(outFiles(r)['settings.json'].themeMode).toBe('light')
    expect(outFiles(r)['settings.json'].defaultChatThinkingLevel).toBeUndefined()
    expect(outFiles(r)['settings.json'].agentChannelId).toBe('ch-aaaaaa1')
  })

  test('不导出 Key：无需密码；导入时沿用本机同一渠道的 Key，新渠道留空', () => {
    const { doc, keyCount } = build(null)
    expect(keyCount).toBe(0)
    expect(doc.keys.mode).toBe('omitted')
    expect(JSON.stringify(doc)).not.toContain('sk-')
    const current = { 'channels.json': { channels: [{ id: 'ch-aaaaaa1', name: '河菊中转', apiKey: deviceB.enc('keep-me'), models: [] }] } }
    const r = applyBackup({ doc, current, mode: 'replace', encrypt: deviceB.enc })
    const chs = outFiles(r)['channels.json'].channels as Any[]
    expect(decB(chs[0].apiKey)).toBe('keep-me')
    expect(chs[1].apiKey).toBe('')
    expect(r.keysKept).toBe(1)
  })

  test('密码错误 / 缺少密码：抛出中文错误', () => {
    const { doc } = build('right-password')
    expect(() => applyBackup({ doc, current: {}, mode: 'merge', password: 'wrong-password', encrypt: deviceB.enc })).toThrow(/密码不正确/)
    expect(() => applyBackup({ doc, current: {}, mode: 'merge', encrypt: deviceB.enc })).toThrow(/请输入导出时设置的密码/)
    try { applyBackup({ doc, current: {}, mode: 'merge', password: 'nope-nope', encrypt: deviceB.enc }) } catch (e) { expect((e as BackupError).code).toBe('wrong_password') }
  })

  test('密码太短被拒绝', () => { expect(() => build('123')).toThrow(/至少 6 位/) })

  test('损坏 / 空文件 / 非 JSON / 格式不对 / 版本过新', () => {
    const { doc } = build(null)
    const cases: Array<[string, RegExp, string]> = [
      ['', /文件是空的/, 'empty'],
      ['   \n', /文件是空的/, 'empty'],
      ['{"format":"ham-ai-config", "schema', /不是 JSON/, 'not_json'],
      ['[1,2,3]', /不是 HAM 的 AI 配置备份/, 'bad_format'],
      [JSON.stringify({ ...doc, format: 'proma-backup' }), /格式标识不匹配/, 'bad_format'],
      [JSON.stringify({ ...doc, schemaVersion: 2 }), /更新版本的 HAM（格式版本 2）/, 'unsupported_version'],
      [JSON.stringify({ ...doc, schemaVersion: 'x' }), /缺少格式版本/, 'corrupt'],
      [JSON.stringify({ ...doc, config: null }), /缺少配置内容/, 'corrupt'],
      [JSON.stringify({ ...doc, keys: { mode: 'weird' } }), /Key 信息不完整/, 'corrupt'],
    ]
    for (const [text, re, code] of cases) {
      let err: unknown
      try { parseBackup(text) } catch (e) { err = e }
      expect(err).toBeInstanceOf(BackupError)
      expect((err as Error).message).toMatch(re)
      expect((err as BackupError).code).toBe(code as BackupError['code'])
    }
    expect(parseBackup('\uFEFF' + JSON.stringify(doc)).format).toBe(BACKUP_FORMAT)
  })

  test('密文被篡改：按密码错误处理，不会写出半截配置', () => {
    const { doc } = build('pw123456')
    const bad = { ...doc, keys: { ...doc.keys, data: Buffer.from('tampered-bytes-here').toString('base64') } }
    expect(() => applyBackup({ doc: parseBackup(JSON.stringify(bad)), current: {}, mode: 'merge', password: 'pw123456', encrypt: deviceB.enc })).toThrow(/密码不正确/)
  })

  test('部分 Key 读取失败：导出时列出，导入时提示重新填写', () => {
    const src = sourceFiles()
    ;(src['channels.json']!.channels as Any[])[1].apiKey = 'X::from-another-machine'
    const { doc, failedKeys, keyCount } = build('pw123456', src)
    expect(keyCount).toBe(2)
    expect(failedKeys).toEqual(['channels.json: channels[1].apiKey'])
    // 再模拟密钥表里缺一项
    const r0 = applyBackup({ doc, current: {}, mode: 'merge', password: 'pw123456', encrypt: deviceB.enc })
    expect((outFiles(r0)['channels.json'].channels as Any[])[1].apiKey).toBe('')
    const { doc: d2 } = build('pw123456')
    const chs = cfg(d2)['channels.json'].channels as Any[]
    chs[0].apiKey = 'ham-secret:s99'
    const r = applyBackup({ doc: d2, current: {}, mode: 'merge', password: 'pw123456', encrypt: deviceB.enc })
    expect(r.failedKeys).toEqual(['channels.json: channels[河菊中转].apiKey'])
  })

  test('预览：列出渠道（新增 / 覆盖）与各部分', () => {
    const { doc } = build('pw123456')
    const p = previewBackup(doc, { 'channels.json': { channels: [{ id: 'zzz', name: 'DeepSeek' }] } })
    expect(p.channels.map((c) => [c.name, c.action, c.hasKey])).toEqual([['河菊中转', 'new', true], ['DeepSeek', 'overwrite', true]])
    expect(p.needsPassword).toBe(true)
    expect(p.keyCount).toBe(3)
    expect(p.sections.find((s) => s.file === 'web-services.json')?.detail).toBe('1 个搜索服务、0 个生图渠道')
  })

  test('没有任何配置时导出给出提示', () => {
    expect(() => buildBackup({ files: {}, read: deviceA.read, password: null, appVersion: '1', platform: 'x' })).toThrow(/还没有任何 AI 配置/)
  })
})
