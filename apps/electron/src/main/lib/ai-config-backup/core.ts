/**
 * AI 配置备份（导出 / 导入）—— 纯函数部分，不依赖 Electron，可在任意平台单测。
 *
 * 文件格式（JSON）：
 * {
 *   format: 'ham-ai-config', schemaVersion: 1, appVersion, platform, createdAt,
 *   keys: { mode: 'encrypted' | 'omitted', count, kdf?, cipher?, iv?, tag?, data? },
 *   config: { 'channels.json': {...}, 'web-services.json': {...}, ..., '@renderer': { selectedModel } }
 * }
 * - 配置里的 Key 一律替换成占位符 `ham-secret:<id>`；明文 Key 只存在于 keys.data 的密文里
 *   （AES-256-GCM，密钥 = PBKDF2-SHA256(密码, 随机盐, 600000 次)）；
 * - 「不导出 API Key」时占位符为 `ham-secret:omitted`，导入时保留本机已有的 Key（没有则留空）；
 * - 导入时 Key 用本机的安全存储（桌面 safeStorage / 安卓 Keystore 主密钥 / 服务器密钥）重新加密。
 */
import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'

export const BACKUP_FORMAT = 'ham-ai-config'
export const BACKUP_SCHEMA_VERSION = 1
export const KDF_ITERATIONS = 600_000
export const SECRET_PREFIX = 'ham-secret:'
export const OMITTED = `${SECRET_PREFIX}omitted`

/** 通用设置里与 AI 相关的字段（其余界面偏好不导出） */
export const AI_SETTINGS_KEYS = [
  'agentChannelId', 'agentModelId', 'agentThinking', 'agentEffort',
  'defaultOpenAIThinkingLevel', 'defaultThinkingLevel', 'defaultChatThinkingLevel',
  'agentMaxBudgetUsd', 'agentMaxTurns', 'visionRelay', 'voiceDictation',
  // 英语学习模式（含翻译模型）；旧备份文件没有该字段时导入不受影响
  'englishLearning',
] as const

export interface FileSpec {
  /** 相对配置目录的路径；'@renderer' 为界面里的当前选中模型 */
  file: string
  label: string
  /** 从完整文件里取出要导出的部分 */
  pick: (full: Record<string, unknown>) => Record<string, unknown>
  /** 把导入的部分放回完整文件（其余字段保持不变） */
  put: (full: Record<string, unknown>, part: Record<string, unknown>) => Record<string, unknown>
}

const whole: Pick<FileSpec, 'pick' | 'put'> = { pick: (f) => f, put: (_f, p) => p }
function subset(keys: readonly string[]): Pick<FileSpec, 'pick' | 'put'> {
  return {
    pick: (f) => Object.fromEntries(keys.filter((k) => f[k] !== undefined).map((k) => [k, f[k]])),
    put: (f, p) => {
      const out = { ...f }
      for (const k of keys) { if (p[k] === undefined) delete out[k]; else out[k] = p[k] }
      return out
    },
  }
}

/** 导出范围（与「从 Proma 导入」的 AI 相关部分一致；代理、用户档案、默认打开方式、聊天记录不在其中） */
export const AI_CONFIG_FILES: FileSpec[] = [
  { file: 'channels.json', label: '模型渠道与 Key', ...whole },
  { file: 'web-services.json', label: '联网搜索与生图模型', ...subset(['search', 'image']) },
  { file: 'subagents.json', label: '子代理设置', ...whole },
  { file: 'research/settings.json', label: '科研设置', ...whole },
  { file: 'system-prompts.json', label: '提示词', ...whole },
  { file: 'chat-tools.json', label: '聊天工具', ...whole },
  { file: 'settings.json', label: '默认模型、思考深度、视觉助手、语音输入', ...subset(AI_SETTINGS_KEYS) },
  { file: '@renderer', label: '当前选中的对话模型', ...subset(['selectedModel']) },
]

export type BackupErrorCode =
  | 'empty' | 'not_json' | 'bad_format' | 'unsupported_version' | 'corrupt'
  | 'password_required' | 'wrong_password' | 'password_too_short' | 'nothing_to_export'

export class BackupError extends Error {
  constructor(public code: BackupErrorCode, message: string) { super(message); this.name = 'BackupError' }
}

export interface KeysBlock {
  mode: 'encrypted' | 'omitted'
  count: number
  kdf?: { name: 'pbkdf2-sha256'; iterations: number; salt: string }
  cipher?: 'aes-256-gcm'
  iv?: string
  tag?: string
  data?: string
}

export interface BackupDoc {
  format: typeof BACKUP_FORMAT
  schemaVersion: number
  appVersion: string
  platform: string
  createdAt: string
  keys: KeysBlock
  config: Record<string, Record<string, unknown>>
}

/** 本机 Key 的读取结果：plain 为明文；prefix 为密文前的固定前缀（如 'safeStorage:v1:'） */
export type SecretReader = (value: string, fieldName: string) => { plain: string; prefix: string } | 'failed' | null

interface SecretEntry { v: string; p: string }

// ───────────────────────────── 加解密 ─────────────────────────────

export function encryptSecrets(secrets: Record<string, SecretEntry>, password: string, iterations = KDF_ITERATIONS): KeysBlock {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const key = pbkdf2Sync(password, salt, iterations, 32, 'sha256')
  const c = createCipheriv('aes-256-gcm', key, iv)
  const data = Buffer.concat([c.update(JSON.stringify(secrets), 'utf8'), c.final()])
  return {
    mode: 'encrypted', count: Object.keys(secrets).length,
    kdf: { name: 'pbkdf2-sha256', iterations, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm', iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64'),
  }
}

export function decryptSecrets(block: KeysBlock, password: string): Record<string, SecretEntry> {
  if (block.mode !== 'encrypted') return {}
  if (!password) throw new BackupError('password_required', '这个备份里的 API Key 已加密，请输入导出时设置的密码')
  if (!block.kdf || block.kdf.name !== 'pbkdf2-sha256' || !block.iv || !block.tag || !block.data) {
    throw new BackupError('corrupt', '备份文件里的 Key 数据不完整，文件可能已损坏')
  }
  const key = pbkdf2Sync(password, Buffer.from(block.kdf.salt, 'base64'), block.kdf.iterations, 32, 'sha256')
  let text: string
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(block.iv, 'base64'))
    d.setAuthTag(Buffer.from(block.tag, 'base64'))
    text = Buffer.concat([d.update(Buffer.from(block.data, 'base64')), d.final()]).toString('utf8')
  } catch {
    throw new BackupError('wrong_password', '密码不正确，无法解开备份里的 API Key（现有配置没有任何改动）')
  }
  try {
    const parsed = JSON.parse(text) as Record<string, SecretEntry>
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new BackupError('corrupt', '备份文件里的 Key 数据已损坏')
  }
}

// ───────────────────────────── 导出 ─────────────────────────────

/** 遍历 JSON，把本机能读出的 Key 换成占位符 */
export function extractSecrets(
  value: unknown, read: SecretReader, includeKeys: boolean,
  out: { secrets: Record<string, SecretEntry>; failed: string[]; next: number }, path = '', field = '',
): unknown {
  if (typeof value === 'string') {
    if (!value) return value
    const r = read(value, field)
    if (r === null) return value
    if (r === 'failed') { out.failed.push(path); return OMITTED }
    if (!includeKeys) return OMITTED
    const id = `s${++out.next}`
    out.secrets[id] = { v: r.plain, p: r.prefix }
    return SECRET_PREFIX + id
  }
  if (Array.isArray(value)) return value.map((v, i) => extractSecrets(v, read, includeKeys, out, `${path}[${i}]`, field))
  if (value && typeof value === 'object') {
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) o[k] = extractSecrets(v, read, includeKeys, out, path ? `${path}.${k}` : k, k)
    return o
  }
  return value
}

export interface BuildInput {
  files: Record<string, Record<string, unknown> | undefined>
  read: SecretReader
  password: string | null
  appVersion: string
  platform: string
  now?: Date
  iterations?: number
}

export interface BuildResult { doc: BackupDoc; keyCount: number; failedKeys: string[]; sections: string[] }

export function buildBackup(input: BuildInput): BuildResult {
  const includeKeys = input.password !== null
  if (includeKeys && (input.password ?? '').length < 6) throw new BackupError('password_too_short', '密码至少 6 位')
  const out = { secrets: {} as Record<string, SecretEntry>, failed: [] as string[], next: 0 }
  const config: Record<string, Record<string, unknown>> = {}
  const sections: string[] = []
  for (const spec of AI_CONFIG_FILES) {
    const full = input.files[spec.file]
    if (!full || typeof full !== 'object') continue
    const part = spec.pick(full)
    if (Object.keys(part).length === 0) continue
    const failedBefore = out.failed.length
    config[spec.file] = extractSecrets(part, input.read, includeKeys, out) as Record<string, unknown>
    for (let i = failedBefore; i < out.failed.length; i++) out.failed[i] = `${spec.file}: ${out.failed[i]}`
    sections.push(spec.file)
  }
  if (sections.length === 0) throw new BackupError('nothing_to_export', '还没有任何 AI 配置可以导出')
  const keys: KeysBlock = includeKeys && Object.keys(out.secrets).length > 0
    ? encryptSecrets(out.secrets, input.password as string, input.iterations)
    : { mode: includeKeys ? 'encrypted' : 'omitted', count: 0 }
  const doc: BackupDoc = {
    format: BACKUP_FORMAT, schemaVersion: BACKUP_SCHEMA_VERSION, appVersion: input.appVersion,
    platform: input.platform, createdAt: (input.now ?? new Date()).toISOString(), keys, config,
  }
  return { doc, keyCount: Object.keys(out.secrets).length, failedKeys: out.failed, sections }
}

// ───────────────────────────── 读取与校验 ─────────────────────────────

export function parseBackup(text: string): BackupDoc {
  const t = (text ?? '').replace(/^\uFEFF/, '').trim()
  if (!t) throw new BackupError('empty', '文件是空的，不是有效的 HAM 配置备份')
  let raw: unknown
  try { raw = JSON.parse(t) } catch { throw new BackupError('not_json', '文件已损坏或不是 JSON 格式，无法读取') }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BackupError('bad_format', '这不是 HAM 的 AI 配置备份文件')
  const d = raw as Partial<BackupDoc>
  if (d.format !== BACKUP_FORMAT) throw new BackupError('bad_format', '这不是 HAM 的 AI 配置备份文件（格式标识不匹配）')
  if (typeof d.schemaVersion !== 'number' || !Number.isInteger(d.schemaVersion) || d.schemaVersion < 1) {
    throw new BackupError('corrupt', '备份文件缺少格式版本，文件可能已损坏')
  }
  if (d.schemaVersion > BACKUP_SCHEMA_VERSION) {
    throw new BackupError('unsupported_version', `这个备份来自更新版本的 HAM（格式版本 ${d.schemaVersion}），当前版本只支持到 ${BACKUP_SCHEMA_VERSION}，请先升级 HAM 再导入`)
  }
  if (!d.config || typeof d.config !== 'object' || Array.isArray(d.config)) throw new BackupError('corrupt', '备份文件缺少配置内容，文件可能已损坏')
  const keys = d.keys as KeysBlock | undefined
  if (!keys || (keys.mode !== 'encrypted' && keys.mode !== 'omitted')) throw new BackupError('corrupt', '备份文件的 Key 信息不完整，文件可能已损坏')
  for (const [k, v] of Object.entries(d.config)) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new BackupError('corrupt', `备份文件里的「${k}」不是有效的配置`)
  }
  return {
    format: BACKUP_FORMAT, schemaVersion: d.schemaVersion, appVersion: String(d.appVersion ?? ''), platform: String(d.platform ?? ''),
    createdAt: String(d.createdAt ?? ''), keys, config: d.config as BackupDoc['config'],
  }
}

// ───────────────────────────── 合并 ─────────────────────────────

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const isEntityArray = (v: unknown): v is Obj[] => Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) && (typeof x.id === 'string' || typeof x.name === 'string'))
const nameOf = (o: Obj): string | null => (typeof o.name === 'string' && o.name.trim() ? o.name.trim() : null)

function findMatch(list: Obj[], item: Obj): Obj | undefined {
  if (typeof item.id === 'string') { const byId = list.find((x) => x.id === item.id); if (byId) return byId }
  const n = nameOf(item)
  return n ? list.find((x) => nameOf(x) === n) : undefined
}

/** 同名不同 id 的条目：导入数据里的旧 id 统一改成本机 id（让默认模型、复用渠道等引用继续有效） */
export function collectIdRemaps(existing: unknown, imported: unknown, out: Map<string, string>): void {
  if (Array.isArray(imported) && Array.isArray(existing) && isEntityArray(imported)) {
    const ex = existing.filter(isObj)
    for (const item of imported) {
      const m = findMatch(ex, item)
      if (!m) continue
      // 只处理顶层条目（渠道、搜索服务、生图渠道、提示词等）；条目内部（如模型列表）不改 id，避免误伤模型名
      if (typeof item.id === 'string' && typeof m.id === 'string' && item.id !== m.id && item.id.length >= 8) out.set(item.id, m.id)
    }
    return
  }
  if (isObj(imported) && isObj(existing)) for (const k of Object.keys(imported)) collectIdRemaps(existing[k], imported[k], out)
}

export function applyIdRemaps(value: unknown, map: Map<string, string>): unknown {
  if (map.size === 0) return value
  if (typeof value === 'string') return map.get(value) ?? value
  if (Array.isArray(value)) return value.map((v) => applyIdRemaps(v, map))
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, applyIdRemaps(v, map)]))
  return value
}

export interface ResolveCtx {
  secrets: Record<string, SecretEntry>
  encrypt: (plain: string) => string
  reencrypted: number
  kept: number
  failed: string[]
}

/** 解析占位符：有明文 → 本机重新加密；omitted / 缺失 → 沿用本机已有值（没有则留空） */
function resolveSecret(s: string, existing: unknown, ctx: ResolveCtx, path: string): string {
  const keep = typeof existing === 'string' && existing && !existing.startsWith(SECRET_PREFIX) ? existing : ''
  if (s === OMITTED) { if (keep) ctx.kept++; return keep }
  const e = ctx.secrets[s.slice(SECRET_PREFIX.length)]
  if (!e || typeof e.v !== 'string') { ctx.failed.push(path); return keep }
  ctx.reencrypted++
  return (e.p ?? '') + ctx.encrypt(e.v)
}

/**
 * 合并一个文件（或文件片段）。
 * - merge：对象逐字段覆盖；条目数组（有 id / name）同 id 或同名的条目整条覆盖、其余保留、新条目追加；
 * - replace：只保留导入的内容，但 Key 占位符仍会沿用本机同一条目里的 Key。
 */
export function mergeValue(existing: unknown, imported: unknown, mode: 'merge' | 'replace', ctx: ResolveCtx, path = ''): unknown {
  if (typeof imported === 'string' && imported.startsWith(SECRET_PREFIX)) return resolveSecret(imported, existing, ctx, path)
  if (Array.isArray(imported)) {
    const ex = Array.isArray(existing) ? existing : []
    if (!isEntityArray(imported) || !ex.every(isObj)) return imported.map((v, i) => mergeValue(undefined, v, mode, ctx, `${path}[${i}]`))
    const exObjs = ex as Obj[]
    const resolved = imported.map((item, i) => {
      const m = findMatch(exObjs, item)
      // 同 id / 同名的条目整条覆盖（只有 Key 占位符会沿用本机同一条目里的 Key）
      const merged = mergeValue(m, item, 'replace', ctx, `${path}[${nameOf(item) ?? i}]`) as Obj
      if (m && typeof m.id === 'string') merged.id = m.id
      return { m, merged }
    })
    if (mode === 'replace') return resolved.map((r) => r.merged)
    const out: Obj[] = exObjs.map((x) => resolved.find((r) => r.m === x)?.merged ?? x)
    for (const r of resolved) if (!r.m) out.push(r.merged)
    return out
  }
  if (isObj(imported)) {
    const ex = isObj(existing) ? existing : {}
    const out: Obj = mode === 'merge' ? { ...ex } : {}
    for (const [k, v] of Object.entries(imported)) out[k] = mergeValue(ex[k], v, mode, ctx, path ? `${path}.${k}` : k)
    return out
  }
  return imported
}

// ───────────────────────────── 预览与应用 ─────────────────────────────

export interface ChannelPreview { name: string; provider: string; baseUrl: string; models: number; enabled: boolean; hasKey: boolean; action: 'new' | 'overwrite' }
export interface BackupPreview {
  appVersion: string
  platform: string
  createdAt: string
  keysMode: 'encrypted' | 'omitted'
  keyCount: number
  needsPassword: boolean
  sections: Array<{ file: string; label: string; detail?: string }>
  channels: ChannelPreview[]
}

export function previewBackup(doc: BackupDoc, current: Record<string, Record<string, unknown> | undefined>): BackupPreview {
  const sections: BackupPreview['sections'] = []
  for (const spec of AI_CONFIG_FILES) {
    const part = doc.config[spec.file]
    if (!part) continue
    let detail: string | undefined
    if (spec.file === 'web-services.json') {
      const search = isObj(part.search) && Array.isArray(part.search.services) ? part.search.services.length : 0
      const image = isObj(part.image) && Array.isArray(part.image.channels) ? part.image.channels.length : 0
      detail = `${search} 个搜索服务、${image} 个生图渠道`
    } else if (spec.file === 'system-prompts.json') {
      const n = Array.isArray(part.prompts) ? part.prompts.length : 0
      detail = n ? `${n} 条提示词` : undefined
    } else if (spec.file === 'channels.json') {
      detail = `${Array.isArray(part.channels) ? part.channels.length : 0} 个渠道`
    }
    sections.push({ file: spec.file, label: spec.label, detail })
  }
  const imported = Array.isArray(doc.config['channels.json']?.channels) ? (doc.config['channels.json'].channels as Obj[]).filter(isObj) : []
  const exist = Array.isArray(current['channels.json']?.channels) ? (current['channels.json']!.channels as Obj[]).filter(isObj) : []
  const channels: ChannelPreview[] = imported.map((c) => ({
    name: String(c.name ?? '未命名渠道'),
    provider: String(c.provider ?? ''),
    baseUrl: String(c.baseUrl ?? ''),
    models: Array.isArray(c.models) ? c.models.length : 0,
    enabled: c.enabled !== false,
    hasKey: typeof c.apiKey === 'string' && c.apiKey.startsWith(SECRET_PREFIX) && c.apiKey !== OMITTED,
    action: findMatch(exist, c) ? 'overwrite' : 'new',
  }))
  const keyCount = doc.keys.mode === 'encrypted' ? doc.keys.count : 0
  return {
    appVersion: doc.appVersion, platform: doc.platform, createdAt: doc.createdAt,
    keysMode: doc.keys.mode, keyCount, needsPassword: doc.keys.mode === 'encrypted' && keyCount > 0, sections, channels,
  }
}

export interface ApplyInput {
  doc: BackupDoc
  current: Record<string, Record<string, unknown> | undefined>
  mode: 'merge' | 'replace'
  password?: string
  encrypt: (plain: string) => string
}

export interface ApplyResult {
  files: Record<string, Record<string, unknown>>
  keysImported: number
  keysKept: number
  failedKeys: string[]
  channels: number
}

/** 计算导入后的各文件内容（不写盘；任何错误都在写盘前抛出） */
export function applyBackup(input: ApplyInput): ApplyResult {
  const { doc, current, mode } = input
  const secrets = doc.keys.mode === 'encrypted' && doc.keys.count > 0 ? decryptSecrets(doc.keys, input.password ?? '') : {}
  const remaps = new Map<string, string>()
  for (const spec of AI_CONFIG_FILES) {
    const part = doc.config[spec.file]
    if (part) collectIdRemaps(spec.pick(current[spec.file] ?? {}), part, remaps)
  }
  const ctx: ResolveCtx = { secrets, encrypt: input.encrypt, reencrypted: 0, kept: 0, failed: [] }
  const files: Record<string, Record<string, unknown>> = {}
  for (const spec of AI_CONFIG_FILES) {
    const part = doc.config[spec.file]
    if (!part) continue
    const full = current[spec.file] ?? {}
    const before = ctx.failed.length
    const merged = mergeValue(spec.pick(full), applyIdRemaps(part, remaps), mode, ctx) as Record<string, unknown>
    for (let i = before; i < ctx.failed.length; i++) ctx.failed[i] = `${spec.file}: ${ctx.failed[i]}`
    files[spec.file] = spec.put(full, merged)
  }
  const ch = files['channels.json']?.channels
  return { files, keysImported: ctx.reencrypted, keysKept: ctx.kept, failedKeys: ctx.failed, channels: Array.isArray(ch) ? ch.length : 0 }
}
