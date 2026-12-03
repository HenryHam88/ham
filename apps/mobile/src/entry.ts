/**
 * 远程客户端入口：
 * 1. 没有保存连接 → 显示设置页（服务器地址 + 访问令牌）
 * 2. 建立 WebSocket 连接，安装 electron 兼容层，执行桌面版 preload（生成 window.electronAPI）
 * 3. 加载桌面版 Proma 界面（apps/electron/src/renderer/main.tsx）
 */
import './polyfills'
import { Transport, setRewriteBase } from './transport'
import { bindTransport } from './electron-renderer-shim'
import { loadConnection, clearConnection, isAndroidLocal } from './settings'
import { closeTopSheet, handleNotice, handleRequestDone, handleServerRequest, hideBanner, installMenuButton, showConnState, showSetup, toast } from './overlay'
import { installNative } from './native'
import { installMobileLayout } from './mobile-layout'
import './mobile.css'

async function boot(): Promise<void> {
  await installNative({ closeTopSheet, toast })
  const conn = loadConnection()
  if (!conn) { showSetup(); return }

  setRewriteBase(conn.serverUrl)
  const transport = new Transport(conn)
  ;(window as unknown as { __promaTransport: Transport }).__promaTransport = transport
  transport.onState = (s, d) => showConnState(s, d, () => transport.reconnectNow())
  transport.onRequest = (r) => handleServerRequest(transport, r)
  transport.onRequestDone = (id) => handleRequestDone(id)
  transport.onNotice = (n) => handleNotice(transport, n)
  transport.onResync = () => {
    toast('服务器已重启或离线时间过长，正在重新同步…')
    setTimeout(() => location.reload(), 800)
  }

  try {
    await withTimeout(transport.start(), 20000)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    if (/令牌|尝试次数/.test(msg)) {
      clearConnection()
      showSetup(msg, { serverUrl: conn.serverUrl })
      return
    }
    // 网络问题：继续后台重连，界面加载后再自动恢复
    toast('暂时连不上服务器，正在后台重试…', undefined, 6000)
  }
  hideBanner()
  bindTransport(transport)
  // 安卓本地版：内核就在本机，没有“服务器/登录”的概念 → 不显示 ☁ 连接按钮（关于信息在 设置 → 本机（安卓））
  if (!isAndroidLocal()) installMenuButton(transport)
  installMobileLayout()
  await import('../../electron/src/preload/index')
  await import('@/main')
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('连接超时')), ms)
    p.then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

void boot()
