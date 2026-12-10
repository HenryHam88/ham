import { describe, expect, test } from 'bun:test'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { decryptPosix, decryptWindowsV10, looksLikeSafeStorageCipher, reencryptJson, type ReencryptStats } from './crypto'

function winEncrypt(plain: string, key: Buffer): string {
  const nonce = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, nonce)
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return Buffer.concat([Buffer.from('v10'), nonce, body, c.getAuthTag()]).toString('base64')
}
function posixEncrypt(plain: string, password: string, iterations: number): string {
  const key = pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1')
  const c = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20))
  return Buffer.concat([Buffer.from('v10'), c.update(plain, 'utf8'), c.final()]).toString('base64')
}

describe('旧 Proma 密文解密', () => {
  test('Windows AES-GCM：正确密钥解出明文，错误密钥返回 null', () => {
    const key = randomBytes(32)
    const enc = Buffer.from(winEncrypt('sk-hello-123', key), 'base64')
    expect(decryptWindowsV10(enc, key)).toBe('sk-hello-123')
    expect(decryptWindowsV10(enc, randomBytes(32))).toBeNull()
  })
  test('macOS（1003 次）与 Linux peanuts（1 次）', () => {
    expect(decryptPosix(Buffer.from(posixEncrypt('mac-key', 'pw', 1003), 'base64'), 'pw', 1003)).toBe('mac-key')
    expect(decryptPosix(Buffer.from(posixEncrypt('linux-key', 'peanuts', 1), 'base64'), 'peanuts', 1)).toBe('linux-key')
  })
  test('只把 v10/v11 开头的 base64 当作密文', () => {
    expect(looksLikeSafeStorageCipher('https://example.com')).toBeNull()
    expect(looksLikeSafeStorageCipher('plain-text-api-key-0123456789')).toBeNull()
    expect(looksLikeSafeStorageCipher(posixEncrypt('x', 'peanuts', 1))).not.toBeNull()
  })
  test('递归换密钥：成功的替换、失败的保留并记录路径、带前缀的保留前缀', () => {
    const key = randomBytes(32)
    const good = winEncrypt('k1', key)
    const bad = winEncrypt('k2', randomBytes(32))
    const json = { channels: [{ name: 'a', apiKey: good }, { name: 'b', apiKey: bad }], slack: { token: 'safeStorage:v1:' + good }, n: 3 }
    const stats: ReencryptStats = { reencrypted: 0, failed: 0, failedPaths: [] }
    const out = reencryptJson(json, (b) => decryptWindowsV10(b, key), (p) => `NEW(${p})`, stats) as typeof json
    expect(out.channels[0]!.apiKey).toBe('NEW(k1)')
    expect(out.channels[1]!.apiKey).toBe(bad)
    expect(out.slack.token).toBe('safeStorage:v1:NEW(k1)')
    expect(out.n).toBe(3)
    expect(stats).toEqual({ reencrypted: 2, failed: 1, failedPaths: ['channels[1].apiKey'] })
  })
})
