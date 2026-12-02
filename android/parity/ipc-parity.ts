/**
 * IPC 对等清单生成器（bun 运行）
 *
 *   bun android/parity/ipc-parity.ts [上游仓库路径=/workspace/proma-src] [--runtime http://127.0.0.1:PORT TOKEN]
 *
 * 1. 静态扫描上游 apps/electron/src/main 下全部 ipcMain.handle/on/once 注册点，
 *    通过导入 @proma/shared 把常量名解析为真实通道字符串；
 * 2. 按 annotations.json 的规则（正则 → 状态 + 说明）给每个通道标注安卓侧实现状态；
 * 3. 可选 --runtime：向运行中的安卓内核 /api/debug/ipc-channels 拉取实际注册列表，
 *    标记「已注册」并找出漏注册的通道；
 * 4. 输出 docs/IPC-PARITY.md。
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const args = process.argv.slice(2)
const upstream = resolve(args.find((a) => !a.startsWith('--') && !a.startsWith('http') && !/^[a-f0-9]{16,}$/i.test(a)) ?? '/workspace/proma-src')
const rtIdx = args.indexOf('--runtime')
const runtime = rtIdx >= 0 ? { url: args[rtIdx + 1], token: args[rtIdx + 2] } : null
const repoRoot = resolve(import.meta.dir, '../..')

const shared: Record<string, unknown> = { ...(await import(join(upstream, 'packages/shared/src/index.ts'))) }
// 桌面端自有的通道常量（types/*.ts、updater-types.ts 等）
for (const f of walkConst(join(upstream, 'apps/electron/src'))) {
  try { Object.assign(shared, await import(f)) } catch { /* 依赖 electron 的文件跳过，后面按正则兜底 */ }
}
function walkConst(dir: string): string[] {
  return walk(dir).filter((f) => /export const [A-Z_]*IPC_CHANNELS/.test(readFileSync(f, 'utf8')))
}

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    const st = statSync(p)
    if (st.isDirectory()) { if (n !== 'node_modules' && n !== '__tests__') walk(p, out) }
    else if (/\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p)
  }
  return out
}

interface Entry { channel: string; kind: string; file: string; line: number; expr: string }
const mainDir = join(upstream, 'apps/electron/src/main')
const entries: Entry[] = []
const unresolved: Entry[] = []
const re = /ipcMain\.(handle|on|once)\(\s*([A-Za-z_][\w.]*|'[^']+'|"[^"]+"|`[^`]+`)/g
for (const f of walk(mainDir)) {
  const src = readFileSync(f, 'utf8')
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length
    const expr = m[2]
    let channel: string | undefined
    if (/^['"`]/.test(expr)) channel = expr.slice(1, -1)
    else {
      const [obj, key] = expr.split('.')
      const o = shared[obj] as Record<string, string> | undefined
      if (o && key && typeof o[key] === 'string') channel = o[key]
      else {
        // 本文件内的局部常量 const X = 'a:b'
        const lm = new RegExp(`const\\s+${expr}\\s*=\\s*['"\`]([^'"\`]+)`).exec(src)
        if (lm) channel = lm[1]
      }
    }
    const e = { channel: channel ?? `?${expr}`, kind: m[1], file: relative(upstream, f), line, expr }
    ;(channel ? entries : unresolved).push(e)
  }
}

interface Rule { pattern: string; status: string; note: string }
const rules: Rule[] = JSON.parse(readFileSync(join(import.meta.dir, 'annotations.json'), 'utf8')).rules
const compiled = rules.map((r) => ({ ...r, re: new RegExp(r.pattern) }))
function annotate(ch: string): { status: string; note: string } {
  for (const r of compiled) if (r.re.test(ch)) return r
  return { status: '原样', note: '上游主进程代码在 Node 内核中原样运行（electron 兼容层）' }
}

let registered: Set<string> | null = null
if (runtime) {
  const res = await fetch(`${runtime.url}/api/debug/ipc-channels`, { headers: { Authorization: `Bearer ${runtime.token}` } })
  if (!res.ok) throw new Error(`runtime 查询失败 ${res.status}`)
  const j = (await res.json()) as { handle: string[]; on: string[] }
  registered = new Set([...j.handle, ...j.on])
}

const all = [...entries, ...unresolved].sort((a, b) => a.channel.localeCompare(b.channel))
const counts: Record<string, number> = {}
let missing = 0
const rows = all.map((e) => {
  const a = annotate(e.channel)
  counts[a.status] = (counts[a.status] ?? 0) + 1
  let reg = '—'
  if (registered) { reg = registered.has(e.channel) ? '✅' : '❌'; if (!registered.has(e.channel)) missing++ }
  return `| \`${e.channel}\` | ${e.kind} | ${a.status} | ${reg} | ${a.note} | ${e.file}:${e.line} |`
})

const md = [
  '# IPC 对等清单（自动生成）',
  '',
  `> 生成：\`bun android/parity/ipc-parity.ts${runtime ? ' --runtime …' : ''}\`，上游：\`${upstream}\`，时间 ${new Date().toISOString()}`,
  '',
  `共 **${all.length}** 个 ipcMain 注册点（无法解析常量 ${unresolved.length} 个）。` + (registered ? `运行时核对：漏注册 **${missing}** 个。` : '运行时核对：未执行（需连到设备上的内核）。'),
  '',
  '注意：「安卓状态/说明」是设计映射（annotations.json），不代表已在设备上逐项验证；设备验证结果以 VERIFICATION.md 为准。',
  '',
  '状态说明：原样 = 上游代码原样运行；安卓覆盖 = 经 Host RPC 改由安卓原生实现；移动端无意义 = 桌面窗口类操作，在安卓上为安全空操作；降级 = 可用但能力弱于桌面（说明中写明）。',
  '',
  '| 状态 | 数量 |', '|---|---|',
  ...Object.entries(counts).map(([k, v]) => `| ${k} | ${v} |`),
  '',
  '| 通道 | 类型 | 安卓状态 | 运行时已注册 | 说明 | 上游位置 |',
  '|---|---|---|---|---|---|',
  ...rows,
  '',
].join('\n')
writeFileSync(join(repoRoot, 'docs/IPC-PARITY.md'), md)
console.log(`channels=${all.length} unresolved=${unresolved.length}`, counts, registered ? `missing=${missing}` : '')
if (unresolved.length) console.log('unresolved:', unresolved.map((u) => `${u.file}:${u.line} ${u.expr}`).join('\n'))
