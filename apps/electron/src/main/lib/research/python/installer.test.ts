import { describe, expect, test } from 'bun:test'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync, chmodSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PythonInstaller, patchBytes, type PythonPlan, type PythonStatus } from './installer'

const T = '/data/data/com.termux/files'
/** 用系统 tar + xz 造一个 Termux 格式的 .deb（ar: debian-binary, control.tar.xz, data.tar.xz） */
function makeDeb(files: Record<string, string | { link: string }>): Buffer {
  const d = mkdtempSync(join(tmpdir(), 'deb-'))
  const root = join(d, 'root')
  for (const [rel, v] of Object.entries(files)) {
    const p = join(root, 'data/data/com.termux/files', rel)
    mkdirSync(join(p, '..'), { recursive: true })
    if (typeof v === 'string') { writeFileSync(p, v); if (rel.includes('/bin/')) chmodSync(p, 0o755) } else symlinkSync(v.link, p)
  }
  execFileSync('tar', ['-C', root, '-cJf', join(d, 'data.tar.xz'), './data'])
  writeFileSync(join(d, 'control'), 'Package: x\n'); execFileSync('tar', ['-C', d, '-cJf', join(d, 'control.tar.xz'), './control'])
  const parts: [string, Buffer][] = [['debian-binary', Buffer.from('2.0\n')], ['control.tar.xz', readFileSync(join(d, 'control.tar.xz'))], ['data.tar.xz', readFileSync(join(d, 'data.tar.xz'))]]
  const out: Buffer[] = [Buffer.from('!<arch>\n')]
  for (const [n, b] of parts) {
    const h = Buffer.alloc(60, 0x20)
    h.write(n.padEnd(16), 0); h.write('0'.padEnd(12), 16); h.write('0'.padEnd(6), 28); h.write('0'.padEnd(6), 34); h.write('100644'.padEnd(8), 40); h.write(String(b.length).padEnd(10), 48); h.write('`\n', 58)
    out.push(h, b); if (b.length % 2) out.push(Buffer.from('\n'))
  }
  return Buffer.concat(out)
}
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex')

function fixture() {
  const debs: Record<string, Buffer> = {
    'pool/main/p/python/python_3.14_aarch64.deb': makeDeb({
      'usr/bin/python3.14': `#!${T}/usr/bin/sh\necho hi\n`, 'usr/bin/python3': { link: 'python3.14' },
      'usr/lib/python3.14/os.py': `PREFIX = "${T}/usr"\n`, 'usr/lib/python3.14/test/test_big.py': 'x' .repeat(5000),
      'usr/lib/python3.14/__pycache__/os.cpython-314.pyc': 'pyc', 'usr/share/doc/python/README': 'doc', 'usr/include/python3.14/Python.h': 'h',
    }),
    'pool/main/p/python-numpy/python-numpy_2.5_aarch64.deb': makeDeb({
      'usr/lib/python3.14/site-packages/numpy/__init__.py': 'v = 2\n', 'usr/lib/python3.14/site-packages/numpy/core/tests/test_x.py': 't',
      'usr/lib/libopenblas.so': { link: `${T}/usr/lib/libopenblas.so.0` }, 'usr/lib/libopenblas.so.0': 'ELF' + randomBytes(60000).toString('base64'),
    }),
  }
  const plan: PythonPlan = {
    arch: 'aarch64', repo: 'http://mock', generatedAt: 'test', downloadBytes: 0, installedBytes: 100000,
    prune: ['^usr/share/doc/', '^usr/include/', 'usr/lib/python3\\.\\d+/(test|idlelib)/', 'usr/lib/python3\\.\\d+/site-packages/[^/]+(/[^/]+)*/tests?/', '/__pycache__/'],
    packages: Object.entries(debs).map(([f, b]) => ({ name: f.split('/')[3]!, version: '1', filename: f, sha256: sha(b), size: b.length, installedSize: b.length * 3 })),
  }
  plan.downloadBytes = plan.packages.reduce((a, p) => a + p.size, 0)
  const state = { slow: false, requests: [] as string[], ranges: [] as string[], corrupt: new Set<string>(), gone: new Set<string>(), index: '' }
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url); state.requests.push(u)
    const path = u.replace('http://mock/', '')
    if (path.endsWith('/Packages')) return new Response(state.index)
    if (state.gone.has(path)) return new Response('nf', { status: 404 })
    let body = debs[path]; if (!body) return new Response('nf', { status: 404 })
    if (state.corrupt.has(path)) { body = Buffer.from(body); body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 0xff }
    const range = (init?.headers as Record<string, string> | undefined)?.Range
    let start = 0
    if (range) { state.ranges.push(range); start = Number(/bytes=(\d+)-/.exec(range)![1]) }
    const chunk = body.subarray(start)
    const stream = new ReadableStream<Uint8Array>({
      async start(c) {
        for (let i = 0; i < chunk.length; i += 4096) {
          if (state.slow) await new Promise((r) => setTimeout(r, 25))
          if (init?.signal?.aborted) { c.error(new DOMException('aborted', 'AbortError')); return }
          c.enqueue(chunk.subarray(i, i + 4096))
        }
        c.close()
      },
    })
    return new Response(stream, { status: range ? 206 : 200 })
  }) as typeof fetch
  const dir = mkdtempSync(join(tmpdir(), 'pyinst-'))
  const statuses: PythonStatus[] = []
  const mk = (over: Partial<ConstructorParameters<typeof PythonInstaller>[0]> = {}) => new PythonInstaller({ root: join(dir, 'root'), cacheDir: join(dir, 'cache'), plan, fetchFn, emit: (s) => statuses.push(s), selfTest: async () => '3.14.0-test', freeBytes: () => 10 ** 10, ...over })
  return { debs, plan, state, dir, mk, statuses }
}

describe('Python 可选包安装', () => {
  test('下载 → 校验 → 解包（路径重定位、链接、裁剪）→ 卸载', async () => {
    const f = fixture()
    const inst = f.mk()
    await inst.install()
    const s = inst.getStatus()
    expect(s.state).toBe('installed'); expect(s.version).toBe('3.14.0-test')
    const usr = join(f.dir, 'root/usr')
    expect(readFileSync(join(usr, 'lib/python3.14/os.py'), 'utf8')).toBe('PREFIX = "/data/data/ai.proma.android/usr"\n')
    expect(readFileSync(join(usr, 'bin/python3.14'), 'utf8')).toStartWith('#!/data/data/ai.proma.android/usr/bin/sh')
    expect(lstatSync(join(usr, 'bin/python3.14')).mode & 0o100).toBeTruthy()
    expect(readlinkSync(join(usr, 'bin/python3'))).toBe('python3.14')
    expect(readlinkSync(join(usr, 'lib/libopenblas.so'))).toBe('/data/data/ai.proma.android/usr/lib/libopenblas.so.0')
    for (const gone of ['lib/python3.14/test/test_big.py', 'lib/python3.14/__pycache__/os.cpython-314.pyc', 'share/doc/python/README', 'include/python3.14/Python.h', 'lib/python3.14/site-packages/numpy/core/tests/test_x.py']) expect(existsSync(join(usr, gone))).toBe(false)
    expect(existsSync(join(usr, 'lib/python3.14/site-packages/numpy/__init__.py'))).toBe(true)
    // 进度单调、最终 = 总量；下载缓存已清
    const dl = f.statuses.filter((x) => x.state === 'downloading').map((x) => x.done)
    expect(dl.every((v, i) => i === 0 || v >= dl[i - 1]!)).toBe(true)
    expect(Math.max(...dl)).toBe(f.plan.downloadBytes)
    expect(existsSync(join(f.dir, 'cache/python-debs'))).toBe(false)
    // 重新打开（重启内核）仍识别为已安装
    expect(f.mk().getStatus().state).toBe('installed')
    await inst.uninstall()
    expect(inst.getStatus().state).toBe('not-installed')
    expect(existsSync(join(usr, 'bin/python3'))).toBe(false)
    expect(existsSync(join(usr, 'lib/python3.14'))).toBe(false)
    expect(existsSync(join(usr, 'var/lib/proma-python'))).toBe(false)
  })

  test('取消后保留已下载部分，再次安装用 Range 续传', async () => {
    const f = fixture()
    f.state.slow = true
    const inst = f.mk()
    const p = inst.install()
    await new Promise((r) => setTimeout(r, 60))
    inst.cancel()
    await p
    expect(inst.getStatus().state).toBe('cancelled')
    const cached = inst.getStatus().cachedBytes
    expect(cached).toBeGreaterThan(0)
    expect(cached).toBeLessThan(f.plan.downloadBytes)
    f.state.slow = false
    await inst.install()
    expect(inst.getStatus().state).toBe('installed')
    expect(f.state.ranges.length).toBeGreaterThanOrEqual(1)
  })

  test('空间不足、校验失败、固定版本下架', async () => {
    const f = fixture()
    await expect(f.mk({ freeBytes: () => 1000 }).install()).rejects.toThrow('存储空间不足')
    const name = f.plan.packages[1]!.filename
    f.state.corrupt.add(name)
    const inst = f.mk()
    await expect(inst.install()).rejects.toThrow('校验失败')
    expect(inst.getStatus().state).toBe('error')
    // 下架：索引里给出新文件名
    f.state.corrupt.clear(); f.state.gone.add(name)
    const newName = name.replace('2.5', '2.6')
    f.debs[newName] = f.debs[name]!
    f.state.index = `Package: python-numpy\nVersion: 2.6\nFilename: ${newName}\nSize: ${f.debs[name]!.length}\nSHA256: ${sha(f.debs[name]!)}\n\n`
    await inst.install()
    expect(inst.getStatus().state).toBe('installed')
    expect(f.state.requests.some((u) => u.endsWith('/Packages'))).toBe(true)
  })

  test('前缀等长替换', () => {
    expect(patchBytes(Buffer.from(`a${T}/x ${T}`)).toString()).toBe('a/data/data/ai.proma.android/x /data/data/ai.proma.android')
  })
})
