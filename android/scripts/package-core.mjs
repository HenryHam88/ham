#!/usr/bin/env node
/**
 * 打包 Proma 内核（proma-core.zip）并准备各 ABI 的原生件与 bootstrap：
 *  core/ = server-dist（主进程、Agent/终端运行时、界面、资源）+ 外部依赖 node_modules 闭包
 *  jniLibs/<abi>/libnode.so      ← Termux nodejs-lts 的 node（已改前缀），从 nativeLibraryDir 执行，符合 W^X
 *  jniLibs/<abi>/libnodepty.so   ← 交叉编译的 node-pty 原生模块
 *  assets/bootstrap-<arch>.zip   ← 工具前缀（去掉 usr/bin/node，由安装器链接到 libnode.so）
 * 用法：node package-core.mjs
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync, copyFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const repo = resolve(dirname(new URL(import.meta.url).pathname), '../..')
const work = '/workspace/proma-android-work'
const app = join(repo, 'apps/android/app/src')
const serverDist = join(repo, 'apps/server/server-dist')
const stage = join(work, 'core-stage')

// 必须是 `bun run scripts/build.ts --android` 的产物：普通 server 构建把 sharp 留作外部依赖，手机上 require('sharp') 失败 → 内核退出码 1 崩溃循环（v1.0.0）
const distInfo = existsSync(join(serverDist, 'version.json')) ? JSON.parse(readFileSync(join(serverDist, 'version.json'), 'utf8')) : {}
if (distInfo.target !== 'android') {
  console.error('✘ apps/server/server-dist 不是安卓构建（version.json target=' + (distInfo.target ?? '缺失') + '）。先运行：cd apps/server && bun run scripts/build.ts --android --skip-cli')
  process.exit(1)
}
rmSync(stage, { recursive: true, force: true })
mkdirSync(stage, { recursive: true })
cpSync(serverDist, stage, { recursive: true, filter: (s) => !s.endsWith('.map') })

// ---- node_modules 闭包 ----
const roots = ['@earendil-works/pi-coding-agent', '@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-tui', 'node-pty']
const seen = new Set()
function findPkg(name, fromDir) {
  let dir = fromDir
  while (true) {
    const p = join(dir, 'node_modules', name)
    if (existsSync(join(p, 'package.json'))) return p
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}
function copyPkg(name, fromDir) {
  const src = findPkg(name, fromDir)
  if (!src) { console.warn('  ! 缺少依赖', name, '（来自', fromDir, '）'); return }
  const rel = src.slice(repo.length + 1)
  if (seen.has(rel)) return
  seen.add(rel)
  const dest = join(stage, rel.replace(/^apps\/electron\//, ''))
  cpSync(src, dest, { recursive: true, dereference: true, filter: (s) => {
    const b = s.slice(src.length)
    if (/\/node_modules(\/|$)/.test(b)) return false // 嵌套依赖单独复制
    if (/\.(map|md|ts)$/.test(b) && !b.endsWith('.d.ts') && !/\/bin\//.test(b)) return !/\.(map|md)$/.test(b)
    if (/\/(test|tests|__tests__|docs|example|examples)\//.test(b)) return false
    // 桌面平台原生产物（macOS/Windows/Linux 预编译插件与可执行文件）在安卓上不可加载；安卓原生插件来自 jniLibs
    if (/\.(node|dll|dylib|exe|pdb)$/i.test(b)) return false
    if (/\/(darwin|win32|linux)(-(x64|arm64|ia32|arm|x86_64|universal)(-[a-z]+)?)?\//.test(b + '/') && /\/(prebuilds|native|bin|vendor|binaries)\//.test(b)) return false
    if (/\/(prebuilds|build\/Release|deps|third_party)\//.test(b) && name === 'node-pty') return false
    return true
  } })
  const pkg = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'))
  for (const d of Object.keys({ ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) })) {
    if (/^(@img\/|fsevents|@esbuild\/|@rollup\/|@biomejs\/|koffi$|@mariozechner\/clipboard)/.test(d)) continue
    copyPkg(d, src)
  }
}
for (const r of roots) copyPkg(r, join(repo, 'apps/electron'))
console.log(`依赖包 ${seen.size} 个`)
// pdfjs-dist：主进程 PDF 预览按 require.resolve('pdfjs-dist/...') 在运行时加载（esbuild 不会打包）。只带运行需要的文件
{
  const src = findPkg('pdfjs-dist', join(repo, 'apps/electron'))
  const dest = join(stage, 'node_modules/pdfjs-dist')
  mkdirSync(join(dest, 'build'), { recursive: true })
  for (const f of ['package.json', 'build/pdf.min.mjs', 'build/pdf.worker.min.mjs']) cpSync(join(src, f), join(dest, f))
  for (const d of ['cmaps', 'standard_fonts']) cpSync(join(src, d), join(dest, d), { recursive: true })
  console.log('pdfjs-dist 运行时已加入内核')
}
// node-pty 原生模块：安装器把 build/Release/pty.node 链接到 nativeLibraryDir/libnodepty.so
mkdirSync(join(stage, 'node_modules/node-pty/build/Release'), { recursive: true })
writeFileSync(join(stage, 'node_modules/node-pty/build/Release/.android-native'), 'libnodepty.so\n')
// 安卓专用命令行工具（core/bin 在 PATH 中）
cpSync(join(repo, 'android/core-bin'), join(stage, 'bin'), { recursive: true })
// OfficeCLI 包装脚本（getBundledOfficeCliPath() = resources/officecli/officecli）：转到 Ubuntu 中运行，未安装时退出 127 → 回退内置解析器
cpSync(join(repo, 'android/core-resources'), join(stage, 'resources'), { recursive: true })
writeFileSync(join(stage, 'package.json'), JSON.stringify({ name: 'proma-android-core', private: true, type: 'commonjs' }))

function hashDir(dir) {
  const h = createHash('sha256')
  const walk = (d) => { for (const f of readdirSync(d).sort()) { const p = join(d, f); const st = statSync(p); if (st.isDirectory()) walk(p); else { h.update(p.slice(dir.length)); h.update(readFileSync(p)) } } }
  walk(dir)
  return h.digest('hex').slice(0, 16)
}
// 启动冒烟：按安卓宿主方式（PROMA_ANDROID=1、受限环境）在宿主机启动内核，全新/旧 Proma 数据目录都必须就绪
if (process.env.HAM_SKIP_CORE_SMOKE !== '1') execFileSync(process.execPath, [join(repo, 'android/scripts/smoke-core.mjs'), stage], { stdio: 'inherit' })
const coreVer = hashDir(stage)
const mainAssets = join(app, 'main/assets')
mkdirSync(mainAssets, { recursive: true })
rmSync(join(mainAssets, 'proma-core.zip'), { force: true })
execFileSync('python3', [join(repo, 'android/scripts/ziptool.py'), 'create', join(mainAssets, 'proma-core.zip'), stage])
writeFileSync(join(mainAssets, 'proma-core.zip.version'), coreVer)
console.log('proma-core.zip', (statSync(join(mainAssets, 'proma-core.zip')).size / 1e6).toFixed(1), 'MB 版本', coreVer)

// ---- 各 ABI ----
for (const [flavor, arch, abi] of [['arm64', 'aarch64', 'arm64-v8a'], ['x64', 'x86_64', 'x86_64']]) {
  const src = join(work, 'termux', `bootstrap-${arch}.zip`)
  const jni = join(app, flavor, 'jniLibs', abi)
  const assets = join(app, flavor, 'assets')
  mkdirSync(jni, { recursive: true }); mkdirSync(assets, { recursive: true })
  copyFileSync(join(work, 'termux', `work-${arch}`, 'stage/usr/bin/node'), join(jni, 'libnode.so'))
  copyFileSync(join(work, 'nodepty', arch, 'pty.node'), join(jni, 'libnodepty.so'))
  const strip = '/workspace/tools/android-sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip'
  execFileSync(strip, ['--strip-unneeded', join(jni, 'libnodepty.so')])
  // proot 的 loader 由 proot 以 execve 启动：W^X 下必须来自 nativeLibraryDir（PROOT_LOADER 指向它）
  const prootDir = join(work, 'termux', `work-${arch}`, 'stage/usr/libexec/proot')
  for (const [f, lib] of [['loader', 'libproot-loader.so'], ['loader32', 'libproot-loader32.so']]) {
    if (existsSync(join(prootDir, f))) copyFileSync(join(prootDir, f), join(jni, lib))
  }
  const out = join(assets, `bootstrap-${arch}.zip`)
  copyFileSync(src, out)
  execFileSync('python3', [join(repo, 'android/scripts/ziptool.py'), 'delete', out, 'usr/bin/node'])
  const ver = createHash('sha256').update(readFileSync(out)).digest('hex').slice(0, 16)
  writeFileSync(`${out}.version`, ver)
  console.log(flavor, 'bootstrap', (statSync(out).size / 1e6).toFixed(1), 'MB', ver)
}
