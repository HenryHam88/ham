/**
 * 安卓版 sharp 替身：sharp 依赖 libvips 预编译件（无 Android 版本），
 * 这里用宿主的 Bitmap 解码 / 缩放 / 重新编码实现 Proma 用到的子集：
 *   sharp(buf|path).metadata() / .resize() / .flatten() / .jpeg() / .png() / .webp() / .toBuffer() / .toFile()
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { host } from './host-client'

interface Meta { width: number; height: number; format: string }

class SharpAndroid {
  private maxEdge = 16384
  private format: 'jpeg' | 'png' | 'webp' | null = null
  private quality = 85
  private flattenBg: string | null = null
  constructor(private input: Buffer | string) {}

  private withTempInput<T>(fn: (p: string) => Promise<T>): Promise<T> {
    if (typeof this.input === 'string') return fn(this.input)
    const dir = mkdtempSync(join(tmpdir(), 'sharp-'))
    const p = join(dir, 'input')
    writeFileSync(p, this.input)
    return fn(p).finally(() => rmSync(dir, { recursive: true, force: true }))
  }

  async metadata(): Promise<Meta> {
    return this.withTempInput((p) => host.call<Meta>('image.metadata', { path: p }))
  }
  resize(width?: number | { width?: number; height?: number }, height?: number): this {
    const w = typeof width === 'object' ? width.width : width
    const h = typeof width === 'object' ? width.height : height
    const edge = Math.max(w ?? 0, h ?? 0)
    if (edge > 0) this.maxEdge = edge
    return this
  }
  rotate(): this { return this }
  flatten(o?: { background?: string }): this { this.flattenBg = o?.background ?? '#ffffff'; return this }
  jpeg(o?: { quality?: number }): this { this.format = 'jpeg'; if (o?.quality) this.quality = o.quality; return this }
  png(): this { this.format = 'png'; return this }
  webp(o?: { quality?: number }): this { this.format = 'webp'; if (o?.quality) this.quality = o.quality; return this }

  async toBuffer(): Promise<Buffer> {
    return this.withTempInput(async (p) => {
      const dir = mkdtempSync(join(tmpdir(), 'sharp-out-'))
      try {
        const outPath = join(dir, `out.${this.format ?? 'png'}`)
        await host.call('image.resize', { path: p, maxEdge: this.maxEdge, format: this.format ?? 'png', quality: this.quality, outPath, background: this.flattenBg })
        return readFileSync(outPath)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  }
  async toFile(path: string): Promise<{ size: number }> {
    const buf = await this.toBuffer()
    writeFileSync(path, buf)
    return { size: buf.length }
  }
}

function sharp(input: Buffer | string, _opts?: unknown): SharpAndroid { return new SharpAndroid(input) }
export default sharp
export { copyFileSync as __unused }
