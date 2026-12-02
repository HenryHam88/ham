/**
 * HTTP 服务：静态界面、健康检查、上传/下载、远程文件浏览、proma-file 预览、同步 IPC。
 * 所有 /api/*（除 /api/health）都需要 Authorization: Bearer <访问令牌>。
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { mkdir, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { emitIpcSync, listIpcChannels, ipcMain, getProtocolHandler, getServerDataDir, MIME_TYPES } from './shim/electron-main'
import { verifyToken, type ServerConfig } from './config'
import { AuthFailureTracker, TokenBucket } from './rate-limit'
import { BOOT_ID, PROTOCOL_VERSION, serialize, type Gateway } from './gateway'
import { log } from './log'

interface DownloadEntry { path: string; name: string; expiresAt: number }
const downloads = new Map<string, DownloadEntry>()
const DOWNLOAD_TTL_MS = 6 * 60 * 60 * 1000

export function registerDownload(filePath: string, fileName?: string): string {
  const now = Date.now()
  for (const [k, v] of downloads) if (v.expiresAt < now) downloads.delete(k)
  const token = randomUUID()
  const name = fileName || basename(filePath)
  downloads.set(token, { path: filePath, name, expiresAt: now + DOWNLOAD_TTL_MS })
  return `/api/download/${token}/${encodeURIComponent(name)}`
}

/** App 内置 WebView 的来源（Capacitor 默认 https://localhost）始终允许跨域 */
const BUILTIN_ORIGINS = ['https://localhost', 'http://localhost', 'capacitor://localhost']

export interface HttpDeps {
  config: ServerConfig
  gateway: () => Gateway
  webRoot: string
  appVersion: string
  serverVersion: string
}

export function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = req.headers['x-forwarded-for']
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim()
    if (first) return first
  }
  return req.socket.remoteAddress ?? 'unknown'
}

export function createHttpServer(deps: HttpDeps): { server: Server; authFailures: AuthFailureTracker } {
  const { config } = deps
  const authFailures = new AuthFailureTracker()
  const httpLimiter = new TokenBucket(1200, 20)
  const uploadDir = join(getServerDataDir(), 'uploads')

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      log.error('[HTTP] 处理请求失败:', error)
      if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误' })
      else res.end()
    })
  })

  function applyCors(req: IncomingMessage, res: ServerResponse): void {
    const origin = req.headers.origin
    if (!origin) return
    const host = req.headers.host
    const sameOrigin = host && (origin === `http://${host}` || origin === `https://${host}`)
    if (sameOrigin || BUILTIN_ORIGINS.includes(origin) || config.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-File-Name, X-Target-Dir')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, Content-Length')
      res.setHeader('Access-Control-Max-Age', '600')
    }
  }

  function securityHeaders(res: ServerResponse): void {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
  }

  function authorized(req: IncomingMessage, ip: string): boolean {
    const header = req.headers.authorization
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined
    if (verifyToken(config, token)) { authFailures.succeed(ip); return true }
    authFailures.fail(ip)
    return false
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = getClientIp(req, config.trustProxy)
    securityHeaders(res)
    applyCors(req, res)
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
    if (!httpLimiter.take(ip)) { sendJson(res, 429, { error: '请求过于频繁，请稍后再试' }); return }

    const url = new URL(req.url ?? '/', 'http://local')
    const path = url.pathname

    if (path === '/api/health') {
      sendJson(res, 200, { ok: true, name: 'proma-server', protocol: PROTOCOL_VERSION, appVersion: deps.appVersion, serverVersion: deps.serverVersion, bootId: BOOT_ID })
      return
    }

    // 带令牌的一次性下载链接与 proma-file 预览：链接本身即凭证（不可猜测的 UUID），
    // 以便 <img>/<iframe>/系统下载器直接使用（它们无法附带 Authorization 头）。
    if (path.startsWith('/api/download/')) { serveDownload(res, path); return }
    if (path.startsWith('/proma-file/')) { await servePromaFile(req, res, path); return }

    if (path.startsWith('/api/')) {
      if (authFailures.isLocked(ip)) { sendJson(res, 429, { error: `失败次数过多，请 ${authFailures.remainingLockSeconds(ip)} 秒后再试` }); return }
      if (!authorized(req, ip)) { sendJson(res, 401, { error: '访问令牌无效' }); return }

      if (path === '/api/auth/check') { sendJson(res, 200, { ok: true }); return }
      if (path === '/api/debug/ipc-channels') {
        sendJson(res, 200, { handle: listIpcChannels(), on: ipcMain.eventNames().map(String) })
        return
      }
      if (path === '/api/devices') { sendJson(res, 200, { devices: deps.gateway().listDevices() }); return }
      if (path === '/api/ipc-sync' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 8 * 1024 * 1024)).toString('utf8')) as { clientId?: string; c?: string; a?: unknown[] }
        const value = emitIpcSync(String(body.clientId ?? 'sync'), String(body.c ?? ''), Array.isArray(body.a) ? body.a : [])
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        res.end(serialize({ v: value ?? null }))
        return
      }
      if (path === '/api/upload' && req.method === 'POST') { await handleUpload(req, res); return }
      if (path === '/api/fs/list') { listDirectory(res, url.searchParams.get('path')); return }
      if (path === '/api/fs/mkdir' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8')) as { path?: string }
        if (!body.path) { sendJson(res, 400, { error: '缺少路径' }); return }
        await mkdir(resolve(body.path), { recursive: true })
        sendJson(res, 200, { ok: true, path: resolve(body.path) })
        return
      }
      if (path === '/api/fs/download') {
        const p = url.searchParams.get('path')
        if (!p || !existsSync(p) || !statSync(p).isFile()) { sendJson(res, 404, { error: '文件不存在' }); return }
        sendJson(res, 200, { url: registerDownload(resolve(p)) })
        return
      }
      sendJson(res, 404, { error: '未知接口' })
      return
    }

    serveStatic(req, res, path)
  }

  function serveDownload(res: ServerResponse, path: string): void {
    const token = path.split('/')[3] ?? ''
    const entry = downloads.get(token)
    if (!entry || entry.expiresAt < Date.now() || !existsSync(entry.path)) { sendJson(res, 404, { error: '下载链接已失效' }); return }
    const st = statSync(entry.path)
    res.writeHead(200, {
      'content-type': MIME_TYPES[extname(entry.path).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(st.size),
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`,
      'cache-control': 'private, no-store',
    })
    createReadStream(entry.path).pipe(res)
  }

  async function servePromaFile(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const handler = getProtocolHandler('proma-file')
    if (!handler) { res.writeHead(404); res.end(); return }
    // /proma-file/<token>/<rest> → proma-file://<token>/<rest>
    const rest = path.slice('/proma-file/'.length)
    const response = await handler(new Request(`proma-file://${rest}`, { method: req.method ?? 'GET' }))
    const headers: Record<string, string> = {}
    response.headers.forEach((v, k) => { headers[k] = v })
    if (!headers['content-type']) headers['content-type'] = MIME_TYPES[extname(rest).toLowerCase()] ?? 'application/octet-stream'
    headers['cache-control'] = 'private, max-age=300'
    res.writeHead(response.status, headers)
    if (!response.body) { res.end(); return }
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), res)
  }

  async function handleUpload(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const rawName = decodeURIComponent(String(req.headers['x-file-name'] ?? 'upload.bin'))
    const fileName = basename(rawName).replace(/[\u0000-\u001f<>:"|?*]/g, '_').slice(0, 200) || 'upload.bin'
    const targetHeader = req.headers['x-target-dir']
    const targetDir = targetHeader ? resolve(decodeURIComponent(String(targetHeader))) : join(uploadDir, new Date().toISOString().slice(0, 10))
    mkdirSync(targetDir, { recursive: true })
    let target = join(targetDir, fileName)
    if (existsSync(target)) {
      const ext = extname(fileName)
      target = join(targetDir, `${basename(fileName, ext)}-${Date.now().toString(36)}${ext}`)
    }
    const limit = config.maxUploadMB * 1024 * 1024
    const declared = Number(req.headers['content-length'] ?? 0)
    if (declared > limit) { sendJson(res, 413, { error: `文件超过上限 ${config.maxUploadMB}MB` }); return }
    let received = 0
    const out = createWriteStream(target)
    try {
      await pipeline(req, async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          received += chunk.length
          if (received > limit) throw new Error('too large')
          yield chunk
        }
      }, out)
    } catch (error) {
      await unlink(target).catch(() => {})
      sendJson(res, received > limit ? 413 : 400, { error: received > limit ? `文件超过上限 ${config.maxUploadMB}MB` : `上传失败：${String(error)}` })
      return
    }
    log.info(`[上传] ${fileName} → ${target}（${received} 字节）`)
    sendJson(res, 200, { ok: true, path: target, name: basename(target), size: received })
  }

  function listDirectory(res: ServerResponse, rawPath: string | null): void {
    const p = resolve(rawPath || homedir())
    let real: string
    try { real = realpathSync(p) } catch { sendJson(res, 404, { error: `目录不存在：${p}` }); return }
    if (!statSync(real).isDirectory()) { sendJson(res, 400, { error: '不是目录' }); return }
    const entries: Array<{ name: string; path: string; isDirectory: boolean; size: number; mtime: number }> = []
    for (const name of readdirSync(real)) {
      const full = join(real, name)
      try {
        const st = statSync(full)
        entries.push({ name, path: full, isDirectory: st.isDirectory(), size: st.size, mtime: st.mtimeMs })
      } catch { /* 无权限/坏链接 */ }
    }
    entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    sendJson(res, 200, { path: real, parent: dirname(real) === real ? null : dirname(real), home: homedir(), uploads: uploadDir, entries: entries.slice(0, 2000), truncated: entries.length > 2000 })
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, path: string): void {
    const root = deps.webRoot
    let rel = decodeURIComponent(path)
    if (rel.endsWith('/')) rel += 'index.html'
    const full = normalize(join(root, rel))
    if (!full.startsWith(root + sep) && full !== root) { res.writeHead(403); res.end(); return }
    let file = full
    if (!existsSync(file) || !statSync(file).isFile()) {
      // SPA 回退
      if (extname(rel)) { res.writeHead(404); res.end('Not Found'); return }
      file = join(root, 'index.html')
    }
    if (!existsSync(file)) { res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }); res.end('界面文件缺失，请先运行构建（bun run --filter @proma/server build）'); return }
    const st = statSync(file)
    const isHtml = file.endsWith('.html')
    if (isHtml) res.setHeader('X-Frame-Options', 'SAMEORIGIN')
    res.writeHead(200, {
      'content-type': MIME_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(st.size),
      'cache-control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
    })
    if (req.method === 'HEAD') { res.end(); return }
    createReadStream(file).pipe(res)
  }

  return { server, authFailures }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(text)) })
  res.end(text)
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new Error('请求体过大')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}
