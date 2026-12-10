#!/usr/bin/env node
/**
 * 安卓内核启动冒烟测试（宿主机运行，无需模拟器）：
 *  按 NodeCore.kt/CoreEnv.kt 的方式（env -i 受限环境 + PROMA_ANDROID=1 + 假 Host RPC 套接字）启动 core/server.cjs，
 *  分别用「全新数据目录」和「旧版 Proma 数据目录（~/.proma 已有设置/渠道）」验证：
 *  输出 PROMA_READY、界面 HTTP 200、WS 网关可调用 IPC。任一失败 → 退出码 1 并打印内核日志尾部。
 * 用法：node smoke-core.mjs <core 目录 | proma-core.zip>
 * 背景：v1.0.0 APK 的内核用非 --android 构建打包，顶层 require('sharp') 在手机上找不到 → 退出码 1 崩溃循环。
 */
import { spawn, execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const WebSocket = require('ws')
const arg = process.argv[2]
if (!arg) { console.error('用法：node smoke-core.mjs <core 目录 | proma-core.zip>'); process.exit(2) }
const root = mkdtempSync(join(tmpdir(), 'ham-core-smoke-'))
let core = resolve(arg)
if (statSync(core).isFile()) {
  const dir = join(root, 'core')
  mkdirSync(dir)
  execFileSync('unzip', ['-q', core, '-d', dir])
  core = dir
}
if (!existsSync(join(core, 'server.cjs'))) { console.error('找不到 server.cjs：', core); process.exit(2) }

const TOKEN = randomBytes(16).toString('hex')
const SOCKET = `ham-smoke-${process.pid}-${Date.now()}`

// 假 Kotlin HostRpcServer：抽象命名空间套接字、每行 JSON；只回空结果（keystore 不可用时内核会回退本地密钥）
const host = createServer((s) => {
  let buf = ''
  s.setEncoding('utf8')
  s.on('error', () => {})
  s.on('data', (c) => {
    buf += c
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      try { const m = JSON.parse(line); s.write(JSON.stringify({ id: m.id, error: { message: 'smoke host', code: 'UNAVAILABLE' } }) + '\n') } catch {}
    }
  })
})
await new Promise((r) => host.listen({ path: '\0' + SOCKET }, r))

function seedOldProma(home) {
  const d = join(home, '.proma')
  mkdirSync(join(d, 'agent-workspaces/default'), { recursive: true })
  writeFileSync(join(d, 'settings.json'), JSON.stringify({ themeMode: 'system', onboardingCompleted: true, environmentCheckSkipped: true, agentChannelId: 'ch-old-0001abcd', agentModelId: 'gpt-4o', agentWorkspaceId: 'ws-default-01', notificationsEnabled: true }))
  writeFileSync(join(d, 'channels.json'), JSON.stringify({ version: 1, channels: [{ id: 'ch-old-0001abcd', name: '旧渠道', provider: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'PSv1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', models: [{ id: 'gpt-4o', name: 'gpt-4o', enabled: true }], enabled: true, createdAt: 1760000000000, updatedAt: 1760000000000 }] }))
  writeFileSync(join(d, 'agent-workspaces.json'), JSON.stringify({ workspaces: [{ id: 'ws-default-01', name: '默认工作区', slug: 'default', createdAt: 1760000000000, updatedAt: 1760000000000 }] }))
  writeFileSync(join(d, 'web-services.json'), JSON.stringify({ search: {}, image: {} }))
}

function wsCheck(port) {
  return new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`)
    const done = (v) => { try { ws.close() } catch {} res(v) }
    const t = setTimeout(() => done('WS 超时'), 15000)
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token: TOKEN, clientId: 'smoke', protocol: 1, device: { platform: 'smoke' } })))
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString())
      if (m.t === 'welcome') ws.send(JSON.stringify({ t: 'inv', i: 1, c: 'ai-config:export-summary', a: [] }))
      else if (m.t === 'auth-failed') { clearTimeout(t); done('WS 鉴权失败') }
      else if (m.t === 'res' && m.i === 1) { clearTimeout(t); done(m.ok === false || m.error ? `IPC 失败：${JSON.stringify(m.error ?? m).slice(0, 300)}` : null) }
    })
    ws.on('error', (e) => { clearTimeout(t); done(`WS 错误：${e.message}`) })
  })
}

async function run(label, seed) {
  const home = join(root, `home-${label}`)
  mkdirSync(join(home, 'tmp'), { recursive: true })
  if (seed) seedOldProma(home)
  const port = 29000 + Math.floor(Math.random() * 2000)
  const env = {
    HOME: home, TMPDIR: join(home, 'tmp'), PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', TERM: 'xterm-256color',
    PROMA_ANDROID: '1', PROMA_ANDROID_SDK: '34', PROMA_ANDROID_DEVICE: 'Smoke Test', PROMA_TIMEOUT_SCALE: '2',
    PROMA_TOKEN: TOKEN, PROMA_HOST: '127.0.0.1', PROMA_PORT: String(port),
    PROMA_WEB_ROOT: join(core, 'web'), PROMA_RESOURCES_DIR: join(core, 'resources'), PROMA_CORE_DIR: core,
    PROMA_HOST_SOCKET: SOCKET, PROMA_NATIVE_LIB_DIR: join(root, 'nolib'), NODE_OPTIONS: '--max-old-space-size=1024',
  }
  const child = spawn(process.execPath, [join(core, 'server.cjs')], { cwd: home, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', (d) => { log += d })
  child.stderr.on('data', (d) => { log += d })
  const exited = new Promise((r) => child.on('exit', (code, sig) => r(`内核退出（退出码 ${code ?? sig}）`)))
  const ready = new Promise((r) => { const iv = setInterval(() => { if (/^PROMA_READY /m.test(log)) { clearInterval(iv); r(null) } }, 200) })
  const timeout = new Promise((r) => setTimeout(() => r('90 秒内未输出 PROMA_READY'), 90000))
  let err = await Promise.race([ready, exited, timeout])
  if (!err) {
    const r = await fetch(`http://127.0.0.1:${port}/`).catch((e) => ({ status: e.message }))
    if (r.status !== 200) err = `界面 HTTP ${r.status}`
  }
  if (!err) err = await wsCheck(port)
  child.kill('SIGTERM')
  if (err) {
    console.error(`✘ [${label}] ${err}\n---- 内核日志尾部 ----\n${log.split('\n').slice(-40).join('\n')}`)
    return false
  }
  console.log(`✔ [${label}] PROMA_READY、HTTP 200、WS IPC 正常`)
  return true
}

let ok = true
try {
  ok = (await run('fresh', false)) && ok
  ok = (await run('upgrade-from-proma', true)) && ok
} finally {
  host.close()
  rmSync(root, { recursive: true, force: true })
}
process.exit(ok ? 0 : 1)
