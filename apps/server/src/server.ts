/**
 * Proma Server 入口。
 *
 * 用法：
 *   node server.cjs                 启动服务
 *   node server.cjs reset-token     生成新的访问令牌（旧令牌立即失效）
 *   node server.cjs set-token <t>   设置指定的访问令牌（安装脚本使用）
 *   node server.cjs info            查看配置与数据目录
 */
import './preamble'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { app, getServerDataDir } from './shim/electron-main'
import { setShimHub } from './shim/hub'
import { ensureToken, generateToken, hashToken, loadConfig, saveConfig, configPath } from './config'
import { addLogSecret, initFileLog, log } from './log'
import { createHttpServer, getClientIp, registerDownload } from './http-server'
import { Gateway } from './gateway'
import { createPusher } from './push'
import { bootstrapProma, shutdownProma } from './bootstrap'
import { isAndroid, host } from './android/host-client'
import { loadKeystoreMasterKey } from './android/keystore-key'
import { setStorageKey } from './shim/electron-main'
import { startAndroidIntegration } from './android/integration'
import { startWakeScheduler } from './android/wake-scheduler'
import { registerAndroidSettingsIpc } from './android/android-settings'
import { registerAndroidMediaIpc } from './android/android-media'
import { startRunWatchdog, transformInvokeArgs } from './run-watchdog'
import { notifyNetworkChanged, registerNetworkChangeIpc } from './network-change'

const command = process.argv[2]

function printBanner(token: string | null, url: string): void {
  const line = '═'.repeat(60)
  console.log(`\n${line}\n  Proma Server 已启动  (Proma ${app.getVersion()} / server ${process.env.PROMA_SERVER_VERSION ?? 'dev'})\n  监听地址：${url}\n  数据目录：~/.proma（会话与配置） ~/.proma-server（服务器配置/上传/日志）`)
  if (token) {
    console.log(`\n  ★ 首次启动，已生成访问令牌（只显示这一次，请妥善保存）：\n\n      ${token}\n\n  忘记令牌可执行：node server.cjs reset-token`)
  }
  console.log(`${line}\n`)
}

async function main(): Promise<void> {
  if (command === 'reset-token' || command === 'set-token') {
    const config = loadConfig()
    const token = command === 'set-token' ? process.argv[3] : generateToken()
    if (!token || token.length < 16) {
      console.error('令牌至少需要 16 个字符')
      process.exit(1)
    }
    config.tokenHash = hashToken(token)
    saveConfig(config)
    console.log(command === 'reset-token' ? `新的访问令牌：\n\n  ${token}\n\n重启服务后旧令牌立即失效：sudo systemctl restart proma` : '访问令牌已设置')
    return
  }
  if (command === 'info') {
    const config = loadConfig()
    console.log(JSON.stringify({ configFile: configPath(), dataDir: getServerDataDir(), host: config.host, port: config.port, hasToken: !!config.tokenHash, push: { ntfy: !!config.push.ntfyUrl, webhook: !!config.push.webhookUrl }, enableTerminal: config.enableTerminal }, null, 2))
    return
  }

  const logFile = initFileLog(join(getServerDataDir(), 'logs'))
  const config = loadConfig()
  const firstToken = ensureToken(config)
  if (process.env.PROMA_TOKEN) addLogSecret(process.env.PROMA_TOKEN)
  if (firstToken) addLogSecret(firstToken)

  const webRoot = process.env.PROMA_WEB_ROOT || join(__dirname, 'web')
  if (!existsSync(join(webRoot, 'index.html'))) log.warn(`[启动] 未找到界面文件 ${webRoot}/index.html`)

  const appVersion = app.getVersion()
  const serverVersion = process.env.PROMA_SERVER_VERSION ?? 'dev'
  const pusher = createPusher(config)
  let gateway: Gateway | null = null
  const { server, authFailures } = createHttpServer({ config, gateway: () => gateway!, webRoot, appVersion, serverVersion })
  gateway = new Gateway(config, authFailures, {
    registerDownload,
    onEvent: (c, a, v) => pusher.onEvent(c, a, v),
    onNotice: (k, p, v) => pusher.onNotice(k, p, v),
    transformArgs: transformInvokeArgs,
  }, appVersion, serverVersion)
  setShimHub(gateway.hub)

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://local')
    if (url.pathname !== '/api/ws') { socket.destroy(); return }
    gateway!.handleUpgrade(req, socket, head, getClientIp(req, config.trustProxy))
  })

  if (isAndroid) {
    host.start()
    const key = await loadKeystoreMasterKey(getServerDataDir())
    if (key) setStorageKey(key)
  }
  await bootstrapProma()
  startRunWatchdog()
  registerNetworkChangeIpc()
  if (isAndroid) host.on('event:network.changed', (d: { reason?: string }) => { notifyNetworkChanged(d?.reason ?? 'changed') })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => resolve())
  })
  if (isAndroid) {
    // Kotlin 宿主据此判定内核就绪（NodeCore.kt）
    console.log(`PROMA_READY ${config.port}`)
    startAndroidIntegration()
    startWakeScheduler()
    registerAndroidSettingsIpc()
    registerAndroidMediaIpc()
  } else {
    printBanner(firstToken, `http://${config.host}:${config.port}`)
  }
  log.info(`[启动] 日志文件：${logFile}；推送：${pusher.enabled ? '已启用' : '未配置'}；终端：${config.enableTerminal ? '已启用（需登录）' : '已关闭'}`)
  if (config.host === '0.0.0.0' || config.host === '::') {
    log.warn('[安全] 服务直接监听公网地址且未启用 HTTPS，令牌会以明文传输。强烈建议按文档配置 Caddy 反向代理（HTTPS）后改回 127.0.0.1。')
  }

  let stopping = false
  const stop = async (signal: string): Promise<void> => {
    if (stopping) return
    stopping = true
    log.info(`[关闭] 收到 ${signal}，正在停止…`)
    gateway?.closeAll()
    server.close()
    const force = setTimeout(() => process.exit(0), 8000)
    force.unref()
    await shutdownProma()
    process.exit(0)
  }
  process.on('SIGTERM', () => void stop('SIGTERM'))
  process.on('SIGINT', () => void stop('SIGINT'))
  process.on('uncaughtException', (err) => log.error('[未捕获异常]', err))
  process.on('unhandledRejection', (err) => log.error('[未处理的 Promise 拒绝]', err))
}

main().catch((error) => {
  console.error('[启动] 致命错误:', error)
  process.exit(1)
})
