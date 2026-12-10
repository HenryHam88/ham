/**
 * AI 配置备份：导出 / 导入（设置 → 配置备份）
 *
 * 桌面版、安卓本地版、自托管服务器共用这套 IPC（ai-config:*）：
 * - 保存 / 打开对话框走 dialog（桌面为系统对话框，安卓为系统「保存到」/ 文件选择器，服务器为网页下载 / 上传）；
 * - Key 的读取与写回都用本机 safeStorage（桌面钥匙串 / DPAPI，安卓 Keystore 主密钥，服务器本地密钥）。
 * 导入前先把要改动的文件备份为 <文件>.before-ai-config-import-<时间戳>，再整体原子替换；出错时现有配置不变。
 */
import { app, dialog, safeStorage } from 'electron'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { getConfigDir } from '../config-paths'
import { resetSubagentSettingsCache } from '../subagents/settings'
import {
  AI_CONFIG_FILES, BackupError, applyBackup, buildBackup, parseBackup, previewBackup,
  type BackupDoc, type BackupPreview, type SecretReader,
} from './core'

const SECRET_FIELD = /^(api[-_]?key|key|secret|app[-_]?secret|access[-_]?token|token|access[-_]?key|app[-_]?key|password)$/i
const MAX_FILE_BYTES = 20 * 1024 * 1024

export interface ExportOptions { includeKeys: boolean; password?: string; selectedModel?: unknown }
export interface ExportSummary { sections: Array<{ file: string; label: string }>; channels: number; keys: number }
export interface ExportResult { canceled: boolean; filePath?: string; fileName?: string; keyCount?: number; failedKeys?: string[]; sections?: string[] }
export interface ImportPickResult { canceled: boolean; token?: string; fileName?: string; preview?: BackupPreview }
export interface ImportApplyResult { files: string[]; backups: string[]; channels: number; keysImported: number; keysKept: number; failedKeys: string[]; selectedModel?: unknown }

function platformId(): string {
  if (process.env.PROMA_ANDROID === '1') return 'android'
  if (!process.versions.electron) return 'server'
  return process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux'
}

function readJson(rel: string): Record<string, unknown> | undefined {
  const p = join(getConfigDir(), rel)
  if (!existsSync(p)) return undefined
  try {
    const v = JSON.parse(readFileSync(p, 'utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined
  } catch { return undefined }
}

function currentFiles(selectedModel?: unknown): Record<string, Record<string, unknown> | undefined> {
  const out: Record<string, Record<string, unknown> | undefined> = {}
  for (const spec of AI_CONFIG_FILES) {
    out[spec.file] = spec.file === '@renderer' ? (selectedModel ? { selectedModel } : {}) : readJson(spec.file)
  }
  return out
}

function looksLikeCipher(buf: Buffer): boolean {
  const p3 = buf.subarray(0, 3).toString('latin1')
  return p3 === 'v10' || p3 === 'v11' || buf.subarray(0, 4).toString('latin1') === 'PSv1'
}

/** 用本机 safeStorage 判断并读取一个字段是不是 Key */
const readSecret: SecretReader = (value, field) => {
  const m = /^(safeStorage:v1:)?(.*)$/s.exec(value)
  const prefix = m?.[1] ?? ''
  const body = m?.[2] ?? value
  const available = safeStorage.isEncryptionAvailable()
  if (available && body.length >= 24 && /^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    const buf = Buffer.from(body, 'base64')
    try { return { plain: safeStorage.decryptString(buf), prefix } } catch { /* 不是本机密文 */ }
    if (looksLikeCipher(buf)) return 'failed'
    return null
  }
  // 本机没有可用的加密（Key 以明文保存）时按字段名识别
  if (!available && SECRET_FIELD.test(field) && value.length >= 8) return { plain: value, prefix: '' }
  return null
}

function encryptForThisDevice(plain: string): string {
  if (!plain) return ''
  if (!safeStorage.isEncryptionAvailable()) return plain
  return safeStorage.encryptString(plain).toString('base64')
}

function stamp(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

function userError(error: unknown): Error {
  if (error instanceof BackupError) return new Error(error.message)
  return error instanceof Error ? error : new Error(String(error))
}

function defaultSavePath(fileName: string): string {
  if (!process.versions.electron || process.env.PROMA_ANDROID === '1') return fileName
  try { return join(app.getPath('documents'), fileName) } catch { return fileName }
}

export function getExportSummary(): ExportSummary {
  const files = currentFiles()
  const sections = AI_CONFIG_FILES.filter((s) => s.file !== '@renderer' && files[s.file] && Object.keys(s.pick(files[s.file]!)).length > 0).map((s) => ({ file: s.file, label: s.label }))
  const chs = files['channels.json']?.channels
  const channels = Array.isArray(chs) ? chs.length : 0
  let keys = 0
  try {
    keys = buildBackup({ files, read: readSecret, password: 'summary-only', appVersion: '', platform: '', iterations: 1 }).keyCount
  } catch { keys = 0 }
  return { sections, channels, keys }
}

export async function exportAiConfig(opts: ExportOptions): Promise<ExportResult> {
  try {
    const built = buildBackup({
      files: currentFiles(opts.selectedModel), read: readSecret,
      password: opts.includeKeys ? (opts.password ?? '') : null,
      appVersion: app.getVersion(), platform: platformId(),
    })
    const fileName = `HAM-AI配置-${stamp()}.json`
    const r = await dialog.showSaveDialog({
      title: '导出全部 AI 配置',
      defaultPath: defaultSavePath(fileName),
      filters: [{ name: 'HAM AI 配置', extensions: ['json'] }],
    })
    if (r.canceled || !r.filePath) return { canceled: true }
    const filePath = r.filePath.toLowerCase().endsWith('.json') ? r.filePath : `${r.filePath}.json`
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(built.doc, null, 2), { encoding: 'utf8', mode: 0o600 })
    return { canceled: false, filePath, fileName: filePath.split(/[\\/]/).pop(), keyCount: built.keyCount, failedKeys: built.failedKeys, sections: built.sections }
  } catch (error) { throw userError(error) }
}

/** 已选好、待确认导入的备份（只在内存里保留 10 分钟） */
const pending = new Map<string, { doc: BackupDoc; at: number }>()

export function loadBackupText(text: string, fileName = ''): ImportPickResult {
  const doc = parseBackup(text)
  for (const [k, v] of pending) if (Date.now() - v.at > 10 * 60_000) pending.delete(k)
  const token = randomBytes(12).toString('hex')
  pending.set(token, { doc, at: Date.now() })
  return { canceled: false, token, fileName, preview: previewBackup(doc, currentFiles()) }
}

export async function pickImportFile(): Promise<ImportPickResult> {
  const r = await dialog.showOpenDialog({
    title: '导入 AI 配置',
    properties: ['openFile'],
    filters: [{ name: 'HAM AI 配置', extensions: ['json'] }, { name: '所有文件', extensions: ['*'] }],
  })
  const filePath = r.filePaths?.[0]
  if (r.canceled || !filePath) return { canceled: true }
  try {
    if (statSync(filePath).size > MAX_FILE_BYTES) throw new BackupError('corrupt', '文件太大，不是有效的 HAM 配置备份')
    return loadBackupText(readFileSync(filePath, 'utf8'), filePath.split(/[\\/]/).pop())
  } catch (error) { throw userError(error) }
}

/** 先把所有新内容写成临时文件，全部成功后再备份并逐个替换；中途出错则清理临时文件、原配置不动 */
function writeAllAtomic(files: Record<string, Record<string, unknown>>): { written: string[]; backups: string[] } {
  const dir = getConfigDir()
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const temps: Array<{ tmp: string; target: string; rel: string }> = []
  try {
    for (const [rel, data] of Object.entries(files)) {
      const target = join(dir, rel)
      mkdirSync(dirname(target), { recursive: true })
      const tmp = `${target}.ai-import-${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
      temps.push({ tmp, target, rel })
    }
  } catch (error) {
    for (const t of temps) { try { unlinkSync(t.tmp) } catch { /* 忽略 */ } }
    throw new Error(`写入配置失败，现有配置没有改动：${error instanceof Error ? error.message : String(error)}`)
  }
  const backups: string[] = []
  for (const t of temps) {
    if (existsSync(t.target)) {
      const b = `${t.target}.before-ai-config-import-${ts}`
      copyFileSync(t.target, b)
      backups.push(b)
    }
  }
  for (const t of temps) renameSync(t.tmp, t.target)
  return { written: temps.map((t) => t.rel), backups }
}

export function applyImport(opts: { token: string; mode: 'merge' | 'replace'; password?: string; selectedModel?: unknown }): ImportApplyResult {
  const entry = pending.get(opts.token)
  if (!entry) throw new Error('导入已过期，请重新选择备份文件')
  if (opts.mode !== 'merge' && opts.mode !== 'replace') throw new Error('请选择导入方式')
  try {
    const result = applyBackup({ doc: entry.doc, current: currentFiles(opts.selectedModel), mode: opts.mode, password: opts.password, encrypt: encryptForThisDevice })
    const renderer = result.files['@renderer']
    delete result.files['@renderer']
    const { written, backups } = writeAllAtomic(result.files)
    pending.delete(opts.token)
    resetSubagentSettingsCache()
    return {
      files: written, backups, channels: result.channels, keysImported: result.keysImported, keysKept: result.keysKept,
      failedKeys: result.failedKeys, selectedModel: renderer?.selectedModel,
    }
  } catch (error) { throw userError(error) }
}

export function registerAiConfigBackupIpc(ipcMain: Electron.IpcMain): void {
  ipcMain.handle('ai-config:export-summary', () => getExportSummary())
  ipcMain.handle('ai-config:export', (_e, opts: ExportOptions) => exportAiConfig(opts ?? { includeKeys: false }))
  ipcMain.handle('ai-config:import-pick', () => pickImportFile())
  ipcMain.handle('ai-config:import-apply', (_e, opts: { token: string; mode: 'merge' | 'replace'; password?: string; selectedModel?: unknown }) => applyImport(opts))
}
