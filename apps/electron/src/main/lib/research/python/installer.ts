/**
 * 可选的 Python 科学计算包（python / numpy / pandas / scipy / matplotlib 及依赖），首次需要时应用内一键下载。
 *
 * 与 android/prefix/build_prefix.py 同一来源与格式：Termux 官方 apt 仓库的 .deb，
 * 文件内容与符号链接中的 /data/data/com.termux/files 等长替换为 /data/data/ai.proma.android。
 * 清单（termux-plan-<arch>.json）固定版本与 SHA256，由 build_python_plan.py 生成；固定版本被仓库下架（404）时，
 * 读取仓库当前索引取同名包的新版本（同样校验索引里的 SHA256）。
 *
 * 流程：空间检查 → 逐个下载（.part 断点续传，HTTP Range）→ SHA256 校验（不符删除重下一次）→
 * 解包到暂存目录（ar → data.tar.{xz,gz,zst} → tar，路径重定位 + 裁剪）→ 移入前缀 → 记录文件清单 → 自检 import。
 * 卸载按清单删除文件与空目录。全程可取消；取消后已下载的包保留，下次继续。
 */
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, statfsSync, symlinkSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'

export interface PlanPackage { name: string; version: string; filename: string; sha256: string; size: number; installedSize: number }
export interface PythonPlan { arch: string; repo: string; generatedAt: string; packages: PlanPackage[]; prune: string[]; downloadBytes: number; installedBytes: number }

export type PythonState = 'not-installed' | 'checking' | 'downloading' | 'verifying' | 'extracting' | 'testing' | 'installed' | 'error' | 'cancelled' | 'uninstalling'
export interface PythonStatus {
  state: PythonState
  supported: boolean
  /** 已安装时 python 版本 */
  version?: string
  downloadBytes: number
  /** 裁剪后的估计安装体积 */
  installBytes: number
  /** 已安装时实际占用 */
  diskBytes?: number
  /** 下载进度 */
  done: number
  total: number
  current?: string
  packagesDone: number
  packagesTotal: number
  error?: string
  /** 已缓存（可续传）的字节数 */
  cachedBytes: number
}

const OLD = Buffer.from('/data/data/com.termux/files')
const NEW = Buffer.from('/data/data/ai.proma.android')
const PREFIX_REL = 'data/data/com.termux/files/'
/** 裁剪后大约保留的比例（文档、测试集、头文件去掉后） */
const KEEP_RATIO = 0.6 // 实测（2026-12，aarch64）：下载 52.5 MB，裁剪后安装 171 MiB / 清单 305 MB

export interface InstallerOptions {
  /** 安装根目录（其下的 usr/ 即 $PREFIX）；安卓上为 /data/data/ai.proma.android */
  root: string
  /** 下载缓存目录 */
  cacheDir: string
  plan: PythonPlan
  /** 仓库地址（测试时指向 mock 仓库） */
  repo?: string
  fetchFn?: typeof fetch
  emit?: (s: PythonStatus) => void
  /** 解压 xz / zstd 用的程序目录（安卓上为 $PREFIX/bin） */
  binDir?: string
  /** 自检：返回 python 版本；测试中可替换 */
  selfTest?: (python: string) => Promise<string>
  /** 可用空间（测试用） */
  freeBytes?: (dir: string) => number
}

interface Manifest { version: string; installedAt: number; packages: { name: string; version: string }[]; files: string[]; dirs: string[]; bytes: number }

export class PythonInstaller {
  private status: PythonStatus
  private abort: AbortController | null = null
  private running: Promise<void> | null = null
  constructor(private o: InstallerOptions) {
    const m = this.manifest()
    this.status = {
      state: m ? 'installed' : 'not-installed', supported: true, version: m?.version, diskBytes: m?.bytes,
      downloadBytes: o.plan.downloadBytes, installBytes: Math.round(o.plan.installedBytes * KEEP_RATIO),
      done: 0, total: o.plan.downloadBytes, packagesDone: 0, packagesTotal: o.plan.packages.length, cachedBytes: this.cachedBytes(),
    }
  }

  get prefix(): string { return join(this.o.root, 'usr') }
  get python(): string { return join(this.prefix, 'bin', 'python3') }
  private get manifestPath(): string { return join(this.prefix, 'var', 'lib', 'proma-python', 'manifest.json') }
  private get debDir(): string { return join(this.o.cacheDir, 'python-debs') }

  manifest(): Manifest | null {
    try { return JSON.parse(readFileSync(this.manifestPath, 'utf8')) as Manifest } catch { return null }
  }
  isInstalled(): boolean { return !!this.manifest() && existsSync(this.python) }

  getStatus(): PythonStatus { return { ...this.status, cachedBytes: this.status.state === 'downloading' ? this.status.cachedBytes : this.cachedBytes() } }
  private set(patch: Partial<PythonStatus>): void { this.status = { ...this.status, ...patch }; this.o.emit?.(this.getStatus()) }

  private cachedBytes(): number {
    let n = 0
    for (const p of this.o.plan.packages) {
      for (const f of [this.debPath(p), this.debPath(p) + '.part']) { try { n += statSync(f).size } catch { /* 无 */ } }
    }
    return Math.min(n, this.o.plan.downloadBytes)
  }
  private debPath(p: PlanPackage): string { return join(this.debDir, `${p.name}_${p.version.replace(/[^\w.+-]/g, '_')}.deb`) }

  /** 开始安装（已在进行时返回同一个任务） */
  install(): Promise<void> {
    if (this.running) return this.running
    if (this.isInstalled()) { this.set({ state: 'installed' }); return Promise.resolve() }
    this.abort = new AbortController()
    this.running = this.doInstall(this.abort.signal).catch((e) => {
      const cancelled = this.abort?.signal.aborted
      this.set({ state: cancelled ? 'cancelled' : 'error', error: cancelled ? undefined : (e instanceof Error ? e.message : String(e)), current: undefined })
      if (!cancelled) throw e
    }).finally(() => { this.running = null; this.abort = null; rmSync(join(this.o.root, '.proma-python-stage'), { recursive: true, force: true }) })
    return this.running
  }

  cancel(): void { this.abort?.abort() }

  private free(dir: string): number {
    if (this.o.freeBytes) return this.o.freeBytes(dir)
    mkdirSync(dir, { recursive: true })
    const s = statfsSync(dir)
    return Number(s.bavail) * Number(s.bsize)
  }

  private async doInstall(signal: AbortSignal): Promise<void> {
    const plan = this.o.plan
    this.set({ state: 'checking', error: undefined, done: 0, packagesDone: 0 })
    // 空间：剩余未下载 + 解包后体积（暂存与最终在同一分区，移动不额外占用）+ 10% 余量
    const need = Math.max(0, plan.downloadBytes - this.cachedBytes()) + Math.round(plan.installedBytes * KEEP_RATIO * 1.1)
    const free = this.free(this.o.root)
    if (free < need) throw new Error(`手机存储空间不足：需要约 ${mb(need)}，当前可用 ${mb(free)}。清理一些空间后再试`)
    mkdirSync(this.debDir, { recursive: true })

    // 1) 下载 + 校验
    let done = 0
    this.set({ state: 'downloading', total: plan.downloadBytes })
    let index: Map<string, { filename: string; sha256: string; size: number; version: string }> | null = null
    const files: { pkg: PlanPackage; path: string }[] = []
    for (const p0 of plan.packages) {
      let p = p0
      if (signal.aborted) throw new Error('已取消')
      this.set({ current: p.name })
      let path = this.debPath(p)
      try {
        await this.download(p, path, signal, (n) => this.set({ done: done + n, cachedBytes: this.cachedBytes() }))
      } catch (e) {
        if (!(e instanceof HttpError && e.status === 404)) throw e
        // 固定版本被下架：读当前索引取新版本
        index ??= await this.fetchIndex(signal)
        const cur = index.get(p.name)
        if (!cur) throw new Error(`软件源里找不到 ${p.name}`)
        p = { ...p, ...cur }
        path = this.debPath(p)
        await this.download(p, path, signal, (n) => this.set({ done: done + n }))
      }
      this.set({ state: 'verifying' })
      if ((await sha256File(path)) !== p.sha256) {
        // 校验失败：删除重下一次
        rmSync(path, { force: true })
        await this.download(p, path, signal, (n) => this.set({ done: done + n }))
        if ((await sha256File(path)) !== p.sha256) { rmSync(path, { force: true }); throw new Error(`${p.name} 校验失败（SHA256 不符），已删除，请稍后重试`) }
      }
      done += p0.size
      files.push({ pkg: p, path })
      this.set({ state: 'downloading', done, packagesDone: files.length })
    }

    // 2) 解包到暂存目录
    this.set({ state: 'extracting', current: undefined, packagesDone: 0 })
    const stage = join(this.o.root, '.proma-python-stage')
    rmSync(stage, { recursive: true, force: true })
    mkdirSync(stage, { recursive: true })
    const prune = plan.prune.map((r) => new RegExp(r))
    const record = { files: new Set<string>(), links: [] as { target: string; rel: string; hard?: boolean }[] }
    let k = 0
    for (const f of files) {
      if (signal.aborted) throw new Error('已取消')
      this.set({ current: f.pkg.name, packagesDone: k })
      await this.extractDeb(f.path, stage, prune, record)
      k++
    }
    // 3) 移入前缀（文件逐个 rename；已存在的同名文件覆盖——都是我们自己的包）
    const installed: string[] = []
    const dirs = new Set<string>()
    for (const rel of record.files) {
      const src = join(stage, rel), dst = join(this.o.root, rel)
      mkdirSync(dirname(dst), { recursive: true })
      for (let d = dirname(rel); d && d !== '.' && d !== 'usr'; d = dirname(d)) dirs.add(d)
      try { if (lstatSync(dst).isSymbolicLink()) unlinkSync(dst) } catch { /* 不存在 */ }
      renameSync(src, dst)
      installed.push(rel)
    }
    for (const l of record.links) {
      const dst = join(this.o.root, l.rel)
      mkdirSync(dirname(dst), { recursive: true })
      for (let d = dirname(l.rel); d && d !== '.' && d !== 'usr'; d = dirname(d)) dirs.add(d)
      try { unlinkSync(dst) } catch { /* 不存在 */ }
      try { symlinkSync(l.target, dst) } catch (e) { throw new Error(`创建链接 ${l.rel} 失败：${e instanceof Error ? e.message : String(e)}`) }
      installed.push(l.rel)
    }
    // 4) 自检
    this.set({ state: 'testing', current: undefined })
    const version = this.o.selfTest ? await this.o.selfTest(this.python) : await defaultSelfTest(this.python)
    let bytes = 0
    for (const rel of installed) { try { const s = lstatSync(join(this.o.root, rel)); if (s.isFile()) bytes += s.size } catch { /* 忽略 */ } }
    const m: Manifest = { version, installedAt: Date.now(), packages: files.map((f) => ({ name: f.pkg.name, version: f.pkg.version })), files: installed, dirs: [...dirs].sort((a, b) => b.length - a.length), bytes }
    mkdirSync(dirname(this.manifestPath), { recursive: true })
    writeFileSync(this.manifestPath, JSON.stringify(m))
    // 安装成功后删除下载缓存
    rmSync(this.debDir, { recursive: true, force: true })
    this.set({ state: 'installed', version, diskBytes: bytes, current: undefined, packagesDone: files.length, cachedBytes: 0 })
  }

  private async fetchIndex(signal: AbortSignal): Promise<Map<string, { filename: string; sha256: string; size: number; version: string }>> {
    const repo = this.o.repo ?? this.o.plan.repo
    const r = await (this.o.fetchFn ?? fetch)(`${repo}/dists/stable/main/binary-${this.o.plan.arch}/Packages`, { signal })
    if (!r.ok) throw new Error(`读取软件源索引失败（HTTP ${r.status}）`)
    const out = new Map<string, { filename: string; sha256: string; size: number; version: string }>()
    for (const block of (await r.text()).split(/\n\n+/)) {
      const f: Record<string, string> = {}
      for (const line of block.split('\n')) { const i = line.indexOf(':'); if (i > 0 && !/^\s/.test(line)) f[line.slice(0, i)] = line.slice(i + 1).trim() }
      if (f.Package && f.Filename && f.SHA256) out.set(f.Package, { filename: f.Filename, sha256: f.SHA256, size: Number(f.Size) || 0, version: f.Version ?? '' })
    }
    return out
  }

  /** 下载到 path（先写 .part，支持 Range 续传）；onBytes 报告本包已下载字节 */
  private async download(p: PlanPackage, path: string, signal: AbortSignal, onBytes: (n: number) => void): Promise<void> {
    if (existsSync(path) && statSync(path).size === p.size) { onBytes(p.size); return }
    const part = path + '.part'
    let have = existsSync(part) ? statSync(part).size : 0
    if (have > p.size) { rmSync(part); have = 0 }
    const repo = this.o.repo ?? this.o.plan.repo
    const headers: Record<string, string> = have > 0 ? { Range: `bytes=${have}-` } : {}
    let attempt = 0
    for (;;) {
      try {
        const r = await (this.o.fetchFn ?? fetch)(`${repo}/${p.filename}`, { headers, signal })
        if (r.status === 404) throw new HttpError(404, `${p.name} 在软件源中不存在`)
        if (!r.ok && r.status !== 206) throw new HttpError(r.status, `下载 ${p.name} 失败（HTTP ${r.status}）`)
        // 服务器不支持 Range：从头写
        if (have > 0 && r.status !== 206) { have = 0 }
        const ws = createWriteStream(part, { flags: have > 0 ? 'a' : 'w' })
        let got = have
        try {
          const reader = r.body!.getReader()
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (!ws.write(value)) await new Promise<void>((res) => ws.once('drain', () => res()))
            got += value.byteLength
            onBytes(Math.min(got, p.size))
          }
        } finally { await new Promise<void>((res) => ws.end(() => res())) }
        if (got !== p.size) throw new Error(`${p.name} 下载不完整（${got}/${p.size}）`)
        renameSync(part, path)
        return
      } catch (e) {
        if (signal.aborted || e instanceof HttpError && e.status === 404 || ++attempt >= 3) throw e
        await new Promise((r) => setTimeout(r, 800 * attempt))
        have = existsSync(part) ? statSync(part).size : 0
        if (have > 0) headers.Range = `bytes=${have}-`
      }
    }
  }

  private async extractDeb(debPath: string, stage: string, prune: RegExp[], record: { files: Set<string>; links: { target: string; rel: string; hard?: boolean }[] }): Promise<void> {
    const buf = readFileSync(debPath)
    if (buf.subarray(0, 8).toString('latin1') !== '!<arch>\n') throw new Error(`${debPath} 不是有效的 .deb`)
    let off = 8
    while (off + 60 <= buf.length) {
      const name = buf.subarray(off, off + 16).toString('latin1').trim().replace(/\/$/, '')
      const size = Number(buf.subarray(off + 48, off + 58).toString('latin1').trim())
      const data = buf.subarray(off + 60, off + 60 + size)
      off += 60 + size + (size % 2)
      if (!name.startsWith('data.tar')) continue
      const tar = name.endsWith('.xz') ? await this.pipe('xz', ['-dc'], data) : name.endsWith('.zst') ? await this.pipe('zstd', ['-dc'], data) : name.endsWith('.gz') ? (await import('node:zlib')).gunzipSync(data) : data
      for (const e of parseTar(tar)) {
        const path = e.name.replace(/^\.?\//, '')
        if (!path.startsWith(PREFIX_REL)) continue
        const rel = path.slice(PREFIX_REL.length)
        if (!rel || !(rel.startsWith('usr/') || rel.startsWith('home/')) || rel.includes('..')) continue
        if (prune.some((r) => r.test(rel))) continue
        if (e.type === 'dir') continue
        const dest = join(stage, rel)
        if (e.type === 'symlink') { record.links.push({ target: e.link.split(OLD.toString()).join(NEW.toString()), rel }); record.files.delete(rel); continue }
        if (e.type === 'hardlink') {
          const src = e.link.replace(/^\.?\//, '').slice(PREFIX_REL.length)
          record.links.push({ target: relative(dirname(rel), src) || '.', rel, hard: true }); record.files.delete(rel); continue
        }
        if (e.type !== 'file') continue
        mkdirSync(dirname(dest), { recursive: true })
        writeFileSync(dest, patchBytes(e.data))
        chmodSync(dest, e.mode & 0o111 ? 0o700 : 0o600)
        record.files.add(rel)
      }
    }
  }

  private pipe(tool: string, args: string[], input: Buffer): Promise<Buffer> {
    const bin = this.o.binDir && existsSync(join(this.o.binDir, tool)) ? join(this.o.binDir, tool) : tool
    return new Promise((res, rej) => {
      const c = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] })
      const out: Buffer[] = []; let err = ''
      c.stdout.on('data', (b: Buffer) => out.push(b)); c.stderr.on('data', (b: Buffer) => { err += b.toString() })
      c.on('error', (e) => rej(new Error(`解压需要 ${tool}：${e.message}`)))
      c.on('close', (code) => (code === 0 ? res(Buffer.concat(out)) : rej(new Error(`${tool} 解压失败：${err.slice(0, 200)}`))))
      c.stdin.end(input)
    })
  }

  async uninstall(): Promise<void> {
    if (this.running) throw new Error('正在安装，请先取消')
    const m = this.manifest()
    this.set({ state: 'uninstalling' })
    if (m) {
      for (const rel of m.files) { try { unlinkSync(join(this.o.root, rel)) } catch { /* 已不存在 */ } }
      // 删除 Python 运行时生成的缓存目录（__pycache__）后再删空目录
      for (const d of m.dirs) {
        const abs = join(this.o.root, d)
        try { for (const n of readdirSync(abs)) if (n === '__pycache__') rmSync(join(abs, n), { recursive: true, force: true }) } catch { /* 无 */ }
      }
      for (const d of m.dirs) { try { rmdirSync(join(this.o.root, d)) } catch { /* 非空或不存在 */ } }
      rmSync(dirname(this.manifestPath), { recursive: true, force: true })
    }
    rmSync(this.debDir, { recursive: true, force: true })
    this.set({ state: 'not-installed', version: undefined, diskBytes: undefined, done: 0, packagesDone: 0, cachedBytes: 0, error: undefined })
  }

  /** 清掉下载缓存（未装完时占用的空间） */
  clearCache(): void { if (!this.running) { rmSync(this.debDir, { recursive: true, force: true }); this.set({ cachedBytes: 0 }) } }
}

class HttpError extends Error { constructor(readonly status: number, msg: string) { super(msg) } }

export function patchBytes(b: Buffer): Buffer {
  let i = b.indexOf(OLD)
  if (i < 0) return b
  const out = Buffer.from(b)
  while (i >= 0) { NEW.copy(out, i); i = out.indexOf(OLD, i + OLD.length) }
  return out
}

function mb(n: number): string { return `${Math.ceil(n / 1048576)} MB` }

function sha256File(path: string): Promise<string> {
  return new Promise((res, rej) => { const h = createHash('sha256'); createReadStream(path).on('data', (c) => h.update(c)).on('error', rej).on('end', () => res(h.digest('hex'))) })
}

function defaultSelfTest(python: string): Promise<string> {
  return new Promise((res, rej) => {
    const c = spawn(python, ['-c', 'import sys, numpy, pandas, scipy, matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot; print(sys.version.split()[0])'], { env: { ...process.env, MPLBACKEND: 'Agg', MPLCONFIGDIR: join(process.env.TMPDIR ?? '/tmp', 'mpl') } })
    let out = '', err = ''
    const t = setTimeout(() => c.kill('SIGKILL'), 120_000)
    c.stdout.on('data', (b: Buffer) => { out += b }); c.stderr.on('data', (b: Buffer) => { err += b })
    c.on('error', (e) => { clearTimeout(t); rej(new Error(`Python 启动失败：${e.message}`)) })
    c.on('close', (code) => { clearTimeout(t); code === 0 ? res(out.trim()) : rej(new Error(`Python 自检失败：${err.trim().split('\n').slice(-2).join(' ').slice(0, 300)}`)) })
  })
}

// ---------- 最小 tar 解析（ustar + GNU 长文件名 + pax path/linkpath） ----------
interface TarEntry { name: string; type: 'file' | 'dir' | 'symlink' | 'hardlink' | 'other'; mode: number; link: string; data: Buffer }
export function* parseTar(buf: Buffer): Generator<TarEntry> {
  let off = 0
  let longName: string | null = null, longLink: string | null = null
  let pax: Record<string, string> = {}
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    const str = (a: number, l: number): string => { const s = h.subarray(a, a + l); const z = s.indexOf(0); return s.subarray(0, z < 0 ? l : z).toString('utf8') }
    const num = (a: number, l: number): number => {
      if (h[a]! & 0x80) { let n = 0; for (let i = a + 1; i < a + l; i++) n = n * 256 + h[i]!; return n }
      return parseInt(str(a, l).trim() || '0', 8)
    }
    const size = num(124, 12)
    const flag = String.fromCharCode(h[156]! || 48)
    const data = buf.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
    if (flag === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue }
    if (flag === 'K') { longLink = data.toString('utf8').replace(/\0+$/, ''); continue }
    if (flag === 'x') { pax = parsePax(data); continue }
    if (flag === 'g') continue
    const prefix = str(345, 155)
    let name = longName ?? pax.path ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100))
    const link = longLink ?? pax.linkpath ?? str(157, 100)
    longName = longLink = null; pax = {}
    if (!name) continue
    name = name.replace(/\/+$/, (m) => (flag === '5' ? '' : m))
    const type = flag === '0' || flag === '7' ? 'file' : flag === '5' ? 'dir' : flag === '2' ? 'symlink' : flag === '1' ? 'hardlink' : 'other'
    yield { name, type, mode: num(100, 8), link, data }
  }
}
function parsePax(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let i = 0
  while (i < b.length) {
    const sp = b.indexOf(0x20, i); if (sp < 0) break
    const len = Number(b.subarray(i, sp).toString()); if (!len) break
    const rec = b.subarray(sp + 1, i + len - 1).toString('utf8')
    const eq = rec.indexOf('='); if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    i += len
  }
  return out
}
