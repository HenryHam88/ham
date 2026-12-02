/**
 * 服务器日志：同时输出到控制台（systemd/docker 可收集）和滚动日志文件
 * ~/.proma-server/logs/server.log（单文件 10MB，保留 5 份）。
 * 日志中的访问令牌会被脱敏。
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { inspect } from 'node:util'

const MAX_BYTES = 10 * 1024 * 1024
const KEEP = 5
let logFile: string | null = null
const secrets = new Set<string>()

export function addLogSecret(secret: string): void {
  if (secret && secret.length >= 8) secrets.add(secret)
}

export function initFileLog(dir: string): string {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  logFile = join(dir, 'server.log')
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug }
  const wrap = (level: string, fn: (...a: unknown[]) => void) => (...args: unknown[]) => {
    fn(...args)
    write(level, args)
  }
  console.log = wrap('INFO', original.log)
  console.info = wrap('INFO', original.info)
  console.warn = wrap('WARN', original.warn)
  console.error = wrap('ERROR', original.error)
  console.debug = (...args: unknown[]) => { if (process.env.PROMA_DEBUG) { original.debug(...args); write('DEBUG', args) } }
  return logFile
}

function redact(text: string): string {
  let out = text
  for (const s of secrets) out = out.split(s).join('***')
  return out
}

function write(level: string, args: unknown[]): void {
  if (!logFile) return
  try {
    const line = `${new Date().toISOString()} ${level} ${redact(args.map((a) => typeof a === 'string' ? a : inspect(a, { depth: 4, breakLength: 200 })).join(' '))}\n`
    rotateIfNeeded()
    appendFileSync(logFile, line)
  } catch {
    /* 日志失败不影响服务 */
  }
}

function rotateIfNeeded(): void {
  if (!logFile || !existsSync(logFile)) return
  if (statSync(logFile).size < MAX_BYTES) return
  for (let i = KEEP - 1; i >= 1; i--) {
    const from = `${logFile}.${i}`
    const to = `${logFile}.${i + 1}`
    if (existsSync(from)) {
      if (i + 1 > KEEP - 1 && existsSync(to)) unlinkSync(to)
      renameSync(from, to)
    }
  }
  renameSync(logFile, `${logFile}.1`)
}

export const log = {
  info: (...a: unknown[]): void => console.log(...a),
  warn: (...a: unknown[]): void => console.warn(...a),
  error: (...a: unknown[]): void => console.error(...a),
}
