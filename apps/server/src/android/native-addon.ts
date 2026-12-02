/**
 * 安卓：原生插件（node-pty 等）放在 nativeLibraryDir/lib*.so（W^X：只有这里的文件可执行/映射），
 * 内核目录里的 build/Release/pty.node 是指向它的符号链接。Node 的 require 会先 realpath，
 * 得到以 .so 结尾的文件名，默认按 .js 解析 → "Invalid or unexpected token"。
 * 这里把 .so 注册为原生插件扩展名（与 .node 相同，走 process.dlopen）。
 */
import Module from 'node:module'

if (process.env.PROMA_ANDROID === '1') {
  const exts = (Module as unknown as { _extensions: Record<string, (m: { exports: unknown }, filename: string) => void> })._extensions
  if (!exts['.so']) exts['.so'] = exts['.node'] ?? ((m, filename) => process.dlopen(m as never, filename))
}
