/**
 * 从旧版 Proma 导入配置（HAM 桌面版首次启动时提示，也可在「数据迁移」里随时执行）。
 *
 * - 只复制，不删除、不修改 ~/.proma 里的任何文件；
 * - 导入范围：模型渠道、联网搜索 / 生图（web-services.json）、子代理、提示词、代理、聊天工具、用户档案、默认打开方式、通用设置、科研设置；
 * - 旧密钥绑定在旧应用的数据目录 / 钥匙串上：先用旧密钥解密，再用 HAM 自己的 safeStorage 重新加密；
 *   解不开的 Key 原样保留并在结果里列出，界面提示用户重新填写；
 * - HAM 里已有的同名文件先备份为 <文件>.before-proma-import-<时间戳>。
 */
import { app, safeStorage } from 'electron'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { getConfigDir } from '../config-paths'
import { readJsonFileSafe, writeJsonFileAtomic } from '../safe-file'
import { decryptPosix, decryptWindowsV10, reencryptJson, type LegacyDecryptor, type ReencryptStats } from './crypto'

const execFileAsync = promisify(execFile)

/** 相对 ~/.proma 的导入文件 */
export const LEGACY_IMPORT_FILES = [
  'channels.json',
  'web-services.json',
  'subagents.json',
  'system-prompts.json',
  'proxy-settings.json',
  'chat-tools.json',
  'user-profile.json',
  'default-apps.json',
  'settings.json',
  'research/settings.json',
] as const

const MARKER = 'proma-import.json'

export interface LegacyImportStatus {
  /** 是否找到旧配置（~/.proma/channels.json 等至少一个） */
  available: boolean
  /** 是否已导入或用户选择了不再提示 */
  handled: boolean
  state?: 'imported' | 'dismissed'
  legacyDir: string
  /** 能导入的文件 */
  files: string[]
}

export interface LegacyImportResult {
  copied: string[]
  backedUp: string[]
  keysReencrypted: number
  keysFailed: number
  /** 需要重新填写 Key 的位置（文件: 字段路径） */
  failedKeys: string[]
  /** 解密方式说明（失败时告诉用户原因） */
  keyNote?: string
}

function legacyDir(): string {
  return join(homedir(), '.proma')
}

function isSupported(): boolean {
  // 安卓本地版本身就使用 ~/.proma，不需要导入
  return process.env.PROMA_ANDROID !== '1' && legacyDir() !== getConfigDir()
}

export function getLegacyImportStatus(): LegacyImportStatus {
  const dir = legacyDir()
  const files = isSupported() ? LEGACY_IMPORT_FILES.filter((f) => existsSync(join(dir, f))) : []
  const marker = readJsonFileSafe<{ state?: 'imported' | 'dismissed' }>(join(getConfigDir(), MARKER))
  return { available: files.length > 0, handled: !!marker?.state, state: marker?.state, legacyDir: dir, files: [...files] }
}

export function dismissLegacyImport(): LegacyImportStatus {
  writeJsonFileAtomic(join(getConfigDir(), MARKER), { state: 'dismissed', at: new Date().toISOString() })
  return getLegacyImportStatus()
}

/** 旧 Proma 的 userData 目录（Windows：%APPDATA%\Proma） */
function legacyUserDataCandidates(): string[] {
  const appData = app.getPath('appData')
  return [join(appData, 'Proma'), join(appData, '@proma', 'electron')]
}

async function buildWindowsDecryptor(): Promise<{ decrypt: LegacyDecryptor | null; note?: string }> {
  for (const dir of legacyUserDataCandidates()) {
    const localState = join(dir, 'Local State')
    if (!existsSync(localState)) continue
    try {
      const state = JSON.parse(readFileSync(localState, 'utf8')) as { os_crypt?: { encrypted_key?: string } }
      const wrapped = Buffer.from(state.os_crypt?.encrypted_key ?? '', 'base64')
      if (wrapped.subarray(0, 5).toString('latin1') !== 'DPAPI') continue
      // 经环境变量传入 PowerShell，避免密钥出现在命令行参数里
      const script = 'Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($env:HAM_DPAPI_IN); $o=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); [Convert]::ToBase64String($o)'
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        env: { ...process.env, HAM_DPAPI_IN: wrapped.subarray(5).toString('base64') },
        windowsHide: true,
        timeout: 20_000,
      })
      const key = Buffer.from(stdout.trim(), 'base64')
      if (key.length === 32) return { decrypt: (b) => decryptWindowsV10(b, key) }
    } catch (error) {
      console.warn('[Proma 导入] 读取旧密钥失败:', error)
    }
  }
  return { decrypt: null, note: '没有找到旧版 Proma 的密钥文件（%APPDATA%\\Proma\\Local State），无法解密旧 Key。' }
}

async function buildMacDecryptor(): Promise<{ decrypt: LegacyDecryptor | null; note?: string }> {
  for (const service of ['Proma Safe Storage', '@proma/electron Safe Storage']) {
    try {
      const { stdout } = await execFileAsync('security', ['find-generic-password', '-w', '-s', service], { timeout: 60_000 })
      const password = stdout.replace(/\n$/, '')
      if (password) return { decrypt: (b) => decryptPosix(b, password, 1003) }
    } catch { /* 没有这个钥匙串条目或用户拒绝 */ }
  }
  return { decrypt: null, note: '无法读取钥匙串里的「Proma Safe Storage」，旧 Key 需要重新填写。' }
}

function buildLinuxDecryptor(): { decrypt: LegacyDecryptor; note?: string } {
  // basic 后端（v10，固定口令）；Secret Service 后端（v11）的口令无法离线取得，解不开时提示重填
  return { decrypt: (b) => decryptPosix(b, 'peanuts', 1) ?? decryptPosix(b, '', 1) }
}

async function buildDecryptor(): Promise<{ decrypt: LegacyDecryptor | null; note?: string }> {
  if (process.platform === 'win32') return buildWindowsDecryptor()
  if (process.platform === 'darwin') return buildMacDecryptor()
  return buildLinuxDecryptor()
}

function encryptForHam(plain: string): string {
  if (!safeStorage.isEncryptionAvailable()) return plain
  return safeStorage.encryptString(plain).toString('base64')
}

export async function runLegacyImport(): Promise<LegacyImportResult> {
  if (!isSupported()) throw new Error('当前环境不需要从 Proma 导入')
  const src = legacyDir()
  const dst = getConfigDir()
  const files = LEGACY_IMPORT_FILES.filter((f) => existsSync(join(src, f)))
  if (files.length === 0) throw new Error(`没有在 ${src} 找到可导入的 Proma 配置`)

  const { decrypt, note } = await buildDecryptor()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const result: LegacyImportResult = { copied: [], backedUp: [], keysReencrypted: 0, keysFailed: 0, failedKeys: [], keyNote: undefined }

  for (const rel of files) {
    const from = join(src, rel)
    const to = join(dst, rel)
    mkdirSync(dirname(to), { recursive: true })
    if (existsSync(to)) {
      const backup = `${to}.before-proma-import-${stamp}`
      copyFileSync(to, backup)
      result.backedUp.push(backup)
    }
    let parsed: unknown
    try { parsed = JSON.parse(readFileSync(from, 'utf8')) } catch { parsed = undefined }
    if (parsed === undefined) {
      copyFileSync(from, to)
      result.copied.push(rel)
      continue
    }
    const stats: ReencryptStats = { reencrypted: 0, failed: 0, failedPaths: [] }
    const next = reencryptJson(parsed, decrypt ?? (() => null), encryptForHam, stats)
    writeJsonFileAtomic(to, next as object)
    result.copied.push(rel)
    result.keysReencrypted += stats.reencrypted
    result.keysFailed += stats.failed
    for (const p of stats.failedPaths) result.failedKeys.push(`${rel}: ${p}`)
  }
  if (result.keysFailed > 0) result.keyNote = note ?? '部分 Key 无法用旧密钥解开（旧版可能用的是系统密钥服务），请在设置里重新填写。'
  writeJsonFileAtomic(join(dst, MARKER), { state: 'imported', at: new Date().toISOString(), from: src, files: result.copied, keysFailed: result.keysFailed })
  return result
}

export function registerLegacyImportIpc(ipcMain: Electron.IpcMain): void {
  ipcMain.handle('legacy-import:status', () => getLegacyImportStatus())
  ipcMain.handle('legacy-import:run', () => runLegacyImport())
  ipcMain.handle('legacy-import:dismiss', () => dismissLegacyImport())
  ipcMain.handle('legacy-import:relaunch', () => { app.relaunch(); app.exit(0) })
}
