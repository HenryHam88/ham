/**
 * safeStorage 主密钥：Electron safeStorage 是同步 API，Keystore 调用是异步的。
 * 启动时一次性用 Android Keystore 解开（或生成并封装）32 字节主密钥，此后同步加解密。
 * 磁盘上只保存 Keystore 封装后的密文（safe-storage.key.ks），没有明文密钥。
 */
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { host, isAndroid } from './host-client'

export async function loadKeystoreMasterKey(dataDir: string): Promise<Buffer | null> {
  if (!isAndroid) return null
  const wrapped = join(dataDir, 'safe-storage.key.ks')
  const legacy = join(dataDir, 'safe-storage.key')
  try {
    if (existsSync(wrapped)) {
      const b64 = await host.call<string>('keystore.decrypt', { data: readFileSync(wrapped, 'utf8').trim() }, 15_000)
      return Buffer.from(b64, 'base64')
    }
    const key = existsSync(legacy) ? Buffer.from(readFileSync(legacy, 'utf8').trim(), 'base64') : randomBytes(32)
    const sealed = await host.call<string>('keystore.encrypt', { plain: key.toString('base64') }, 15_000)
    writeFileSync(wrapped, sealed, { mode: 0o600 })
    if (existsSync(legacy)) rmSync(legacy, { force: true })
    return key
  } catch (error) {
    console.error('[android] Keystore 主密钥不可用，回退到本地密钥文件：', error)
    return null
  }
}
