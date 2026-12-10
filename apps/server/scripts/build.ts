#!/usr/bin/env bun
/**
 * 构建 Proma Server：
 *   server-dist/server.cjs           主进程（Node.js 运行，electron 被替换为兼容层）
 *   server-dist/agent-runtime.cjs    Agent 运行时子进程
 *   server-dist/terminal-runtime.cjs 终端运行时子进程
 *   server-dist/resources/           默认 Skills、品牌素材、proma CLI
 *   server-dist/web/                 网页/App 共用的界面（来自 apps/mobile 的 Vite 构建）
 *   server-dist/version.json
 *
 * 选项：--skip-web 跳过界面构建；--skip-cli 跳过 proma CLI 编译
 */
import { build, type Plugin } from 'esbuild'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const serverDir = resolve(import.meta.dir, '..')
const repoRoot = resolve(serverDir, '../..')
const electronDir = join(repoRoot, 'apps/electron')
const mobileDir = join(repoRoot, 'apps/mobile')
const outDir = join(serverDir, 'server-dist')
const args = new Set(process.argv.slice(2))
const isAndroidTarget = args.has('--android')

const electronPkg = JSON.parse(readFileSync(join(electronDir, 'package.json'), 'utf8')) as { version: string }
const serverPkg = JSON.parse(readFileSync(join(serverDir, 'package.json'), 'utf8')) as { version: string }

const shimPath = join(serverDir, 'src/shim/electron-main.ts')
const indexShimPath = join(serverDir, 'src/main-index-shim.ts')

/** 把 'electron' 指向兼容层；把 main/lib 中对 '../index' 的引用指向 index 兼容层 */
const serverAliasPlugin: Plugin = {
  name: 'proma-server-alias',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: shimPath }))
    // 安卓：sharp（libvips）无 Android 预编译件，改用宿主 Bitmap 实现
    if (isAndroidTarget) b.onResolve({ filter: /^sharp$/ }, () => ({ path: join(serverDir, 'src/android/sharp-android.ts') }))
    // 安卓：计划 ↔ 系统日历同步改走 CalendarContract（宿主），替换 macOS EventKit 实现（导出一致）
    if (isAndroidTarget) b.onResolve({ filter: /^\.\/(lib\/)?planning-native-sync-service$/ }, (a) => (
      a.importer.includes(join('apps', 'electron', 'src', 'main')) ? { path: join(serverDir, 'src/android/planning-native-sync-service.ts') } : undefined
    ))
    b.onResolve({ filter: /^\.\.\/index$/ }, (a) => {
      if (a.importer.includes(join('apps', 'electron', 'src', 'main', 'lib'))) return { path: indexShimPath }
      return undefined
    })
    // main/ipc.ts 等同级模块的 import('./index')（动态导入取 getMainWindow）：若不重定向，会把桌面版 index.ts 整个打进来，
    // 首次调用时执行桌面 bootstrap → 二次注册 IPC → 「Attempted to register a second handler」→ 降级模式
    b.onResolve({ filter: /^\.\/index$/ }, (a) => {
      if (a.importer.endsWith(join('apps', 'electron', 'src', 'main', 'ipc.ts')) || /apps[\\/]electron[\\/]src[\\/]main[\\/][^\\/]+\.ts$/.test(a.importer)) return { path: indexShimPath }
      return undefined
    })
  },
}

const external = [
  '@earendil-works/pi-coding-agent',
  '@earendil-works/pi-agent-core',
  '@earendil-works/pi-ai',
  '@earendil-works/pi-tui',
  ...(isAndroidTarget ? [] : ['sharp']),
  'node-pty',
  'bufferutil',
  'utf-8-validate',
  'fsevents',
]

const common = {
  bundle: true,
  platform: 'node' as const,
  format: 'cjs' as const,
  target: 'node22',
  external,
  plugins: [serverAliasPlugin],
  sourcemap: 'linked' as const,
  logLevel: 'warning' as const,
  define: { 'process.env.PROMA_BUILD_TARGET': '"server"' },
  loader: { '.node': 'copy' as const },
}

function step(name: string): void {
  console.log(`\x1b[36m▶ ${name}\x1b[0m`)
}

rmSync(join(outDir, 'server.cjs'), { force: true })
mkdirSync(outDir, { recursive: true })

step('打包主进程 server.cjs')
await build({ ...common, entryPoints: [join(serverDir, 'src/server.ts')], outfile: join(outDir, 'server.cjs') })
step('打包子进程 agent-runtime.cjs / terminal-runtime.cjs')
await build({ ...common, entryPoints: [join(serverDir, 'src/agent-runtime-entry.ts')], outfile: join(outDir, 'agent-runtime.cjs') })
await build({ ...common, entryPoints: [join(serverDir, 'src/terminal-runtime-entry.ts')], outfile: join(outDir, 'terminal-runtime.cjs') })

step('复制资源（默认 Skills、品牌素材）')
const resDir = join(outDir, 'resources')
mkdirSync(resDir, { recursive: true })
cpSync(join(electronDir, 'default-skills'), join(resDir, 'default-skills'), { recursive: true })
cpSync(join(electronDir, 'resources/proma-logos'), join(resDir, 'proma-logos'), { recursive: true })
cpSync(join(electronDir, 'resources/icon.png'), join(resDir, 'icon.png'))
if (existsSync(join(electronDir, 'resources/officecli'))) {
  cpSync(join(electronDir, 'resources/officecli'), join(resDir, 'officecli'), { recursive: true })
}

if (!args.has('--skip-cli')) {
  step('编译 proma CLI（bun build --compile）')
  const r = spawnSync('bun', ['run', 'scripts/build-cli.ts'], { cwd: electronDir, stdio: 'inherit' })
  if (r.status === 0 && existsSync(join(electronDir, 'resources/bin'))) {
    cpSync(join(electronDir, 'resources/bin'), join(resDir, 'bin'), { recursive: true })
  } else {
    console.warn('  ⚠ proma CLI 编译失败，跳过（Skill 中调用 proma 命令将不可用）')
  }
}

if (!args.has('--skip-web')) {
  step('构建界面（apps/mobile → server-dist/web）')
  const r = spawnSync('bun', ['run', 'build'], { cwd: mobileDir, stdio: 'inherit', env: { ...process.env, PROMA_WEB_OUT: join(outDir, 'web') } })
  if (r.status !== 0) {
    console.error('界面构建失败')
    process.exit(1)
  }
}

writeFileSync(join(outDir, 'version.json'), JSON.stringify({ appVersion: electronPkg.version, serverVersion: serverPkg.version, target: isAndroidTarget ? 'android' : 'server', builtAt: new Date().toISOString() }, null, 2))
console.log(`\x1b[32m✔ 构建完成：${outDir}\x1b[0m`)
