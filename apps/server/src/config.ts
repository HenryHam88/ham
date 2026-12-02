/**
 * 服务器配置：~/.proma-server/server.json（权限 600），环境变量优先。
 *
 * 访问令牌只保存 SHA-256 哈希；明文令牌只在生成/重置时显示一次。
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getServerDataDir } from './shim/electron-main'

export interface ServerConfig {
  host: string
  port: number
  /** 访问令牌的 SHA-256（hex） */
  tokenHash: string
  /** 允许跨域访问的来源（App 内置 WebView 的来源默认已允许） */
  allowedOrigins: string[]
  /** 位于反向代理（Caddy/Nginx）之后时设为 true，以便从 X-Forwarded-For 读取真实 IP */
  trustProxy: boolean
  /** 单个上传文件大小上限（MB） */
  maxUploadMB: number
  /** 任务完成 / 需要处理时的推送（手机 App 不在前台时也能收到） */
  push: {
    /** ntfy 服务器与主题，如 https://ntfy.sh/your-secret-topic */
    ntfyUrl?: string
    ntfyToken?: string
    /** 通用 Webhook（POST JSON：{title, body}） */
    webhookUrl?: string
    /** 只有当没有设备在前台时才推送 */
    onlyWhenAway: boolean
  }
  /** 允许在服务器上使用终端（默认开启，仅限已登录用户） */
  enableTerminal: boolean
}

const DEFAULTS: ServerConfig = {
  host: '127.0.0.1',
  port: 8787,
  tokenHash: '',
  allowedOrigins: [],
  trustProxy: false,
  maxUploadMB: 200,
  push: { onlyWhenAway: true },
  enableTerminal: true,
}

export function configPath(): string {
  return join(getServerDataDir(), 'server.json')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

export function generateToken(): string {
  // 32 字节随机数（base64url，43 个字符），足以抵御暴力破解
  return randomBytes(32).toString('base64url')
}

export function loadConfig(): ServerConfig {
  let fileConfig: Partial<ServerConfig> = {}
  const p = configPath()
  if (existsSync(p)) {
    try {
      fileConfig = JSON.parse(readFileSync(p, 'utf8')) as Partial<ServerConfig>
    } catch (error) {
      throw new Error(`无法解析配置文件 ${p}：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const config: ServerConfig = {
    ...DEFAULTS,
    ...fileConfig,
    push: { ...DEFAULTS.push, ...(fileConfig.push ?? {}) },
  }
  if (process.env.PROMA_HOST) config.host = process.env.PROMA_HOST
  if (process.env.PROMA_PORT) config.port = Number(process.env.PROMA_PORT)
  if (process.env.PROMA_TRUST_PROXY) config.trustProxy = process.env.PROMA_TRUST_PROXY === '1' || process.env.PROMA_TRUST_PROXY === 'true'
  if (process.env.PROMA_TOKEN) config.tokenHash = hashToken(process.env.PROMA_TOKEN)
  if (process.env.PROMA_NTFY_URL) config.push.ntfyUrl = process.env.PROMA_NTFY_URL
  if (process.env.PROMA_DISABLE_TERMINAL === '1') config.enableTerminal = false
  return config
}

export function saveConfig(config: ServerConfig): void {
  const p = configPath()
  const tmp = `${p}.tmp`
  writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 })
  renameSync(tmp, p)
}

export function verifyToken(config: ServerConfig, token: unknown): boolean {
  if (typeof token !== 'string' || !token || !config.tokenHash) return false
  const a = Buffer.from(hashToken(token), 'hex')
  const b = Buffer.from(config.tokenHash, 'hex')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** 首次启动若没有令牌则生成一个，返回明文（仅此一次） */
export function ensureToken(config: ServerConfig): string | null {
  if (config.tokenHash) return null
  const token = generateToken()
  config.tokenHash = hashToken(token)
  saveConfig(config)
  return token
}
