/**
 * 旧版 Proma 的 safeStorage 密文解密（纯函数部分，可在任意平台测试）。
 *
 * Electron safeStorage 底层是 Chromium os_crypt：
 * - Windows：'v10' + 12 字节 nonce + 密文 + 16 字节 GCM tag；AES-256-GCM，密钥在 userData/Local State（DPAPI 保护）
 * - macOS：'v10' + AES-128-CBC 密文；密钥 = PBKDF2-SHA1(钥匙串里「<应用名> Safe Storage」的密码, 'saltysalt', 1003, 16)，IV 为 16 个空格
 * - Linux：'v10' 用固定口令 'peanuts'（basic 后端），'v11' 用 Secret Service 里的口令；PBKDF2 迭代 1 次，其余同 macOS
 */
import { createDecipheriv, pbkdf2Sync } from 'node:crypto'

export type LegacyDecryptor = (data: Buffer) => string | null

/** 判断一段 base64 字符串是否像 safeStorage 密文（解码后以 v10 / v11 开头） */
export function looksLikeSafeStorageCipher(value: string): Buffer | null {
  if (value.length < 24 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null
  const buf = Buffer.from(value, 'base64')
  if (buf.length < 19) return null
  const prefix = buf.subarray(0, 3).toString('latin1')
  return prefix === 'v10' || prefix === 'v11' ? buf : null
}

/** Windows：AES-256-GCM（key 来自旧 Local State 经 DPAPI 解出的 32 字节） */
export function decryptWindowsV10(data: Buffer, key: Buffer): string | null {
  try {
    if (data.subarray(0, 3).toString('latin1') !== 'v10' || key.length !== 32) return null
    const nonce = data.subarray(3, 15)
    const tag = data.subarray(data.length - 16)
    const body = data.subarray(15, data.length - 16)
    const d = createDecipheriv('aes-256-gcm', key, nonce)
    d.setAuthTag(tag)
    return Buffer.concat([d.update(body), d.final()]).toString('utf8')
  } catch {
    return null
  }
}

/** macOS / Linux：AES-128-CBC，key = PBKDF2-SHA1(password, 'saltysalt', iterations, 16) */
export function decryptPosix(data: Buffer, password: string, iterations: number): string | null {
  try {
    const prefix = data.subarray(0, 3).toString('latin1')
    if (prefix !== 'v10' && prefix !== 'v11') return null
    const key = pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1')
    const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
    const out = Buffer.concat([d.update(data.subarray(3)), d.final()]).toString('utf8')
    // 错误密钥偶尔也能通过 PKCS#7 校验：拒绝含控制字符的结果
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000e-\u001f]/.test(out)) return null
    return out
  } catch {
    return null
  }
}

export interface ReencryptStats {
  reencrypted: number
  failed: number
  /** 解密失败的字段路径（如 channels[2].apiKey），用于提示用户重新填写 */
  failedPaths: string[]
}

/**
 * 递归遍历 JSON：把能用旧密钥解开的 safeStorage 密文换成新密钥加密的密文。
 * 支持带前缀的写法（如 Slack 的 'safeStorage:v1:'）。解不开的字段原样保留并记录路径。
 */
export function reencryptJson(
  value: unknown,
  decrypt: LegacyDecryptor,
  encrypt: (plain: string) => string,
  stats: ReencryptStats,
  path = '',
): unknown {
  if (typeof value === 'string') {
    const m = /^(safeStorage:v1:)?(.*)$/s.exec(value)
    const prefix = m?.[1] ?? ''
    const body = m?.[2] ?? value
    const buf = looksLikeSafeStorageCipher(body)
    if (!buf) return value
    const plain = decrypt(buf)
    if (plain === null) {
      stats.failed++
      stats.failedPaths.push(path || '(root)')
      return value
    }
    stats.reencrypted++
    return prefix + encrypt(plain)
  }
  if (Array.isArray(value)) return value.map((v, i) => reencryptJson(v, decrypt, encrypt, stats, `${path}[${i}]`))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = reencryptJson(v, decrypt, encrypt, stats, path ? `${path}.${k}` : k)
    return out
  }
  return value
}
