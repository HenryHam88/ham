import { describe, expect, test } from 'bun:test'
import {
  LearningCache, cacheKey, cleanTranslation, extractWords, hashText, isMostlyEnglish, normalizeWord,
  parseGrammar, parseJsonObject, parseSingleMeaning, parseWordMap, pickDefaultModel, stripNonProse,
} from './core'

describe('english-learning core', () => {
  test('cacheKey 依赖消息 id 与内容哈希', () => {
    expect(cacheKey('m1', 'hello')).toBe(`m1:${hashText('hello')}`)
    expect(cacheKey('m1', 'hello')).not.toBe(cacheKey('m1', 'hello!'))
    expect(hashText('a')).toBe(hashText('a'))
  })

  test('normalizeWord / extractWords 跳过代码与公式', () => {
    expect(normalizeWord("Don’t")).toBe("don't")
    const md = 'The quick fox.\n```js\nconst secretToken = 1\n```\nRun `npmInstall` and $x^2 + alphaVar$ then jumps!'
    const stripped = stripNonProse(md)
    expect(stripped).not.toContain('secretToken')
    const words = extractWords(md)
    expect(words).toContain('quick')
    expect(words).toContain('jumps')
    expect(words).not.toContain('secrettoken')
    expect(words).not.toContain('npminstall')
    expect(words).not.toContain('alphavar')
    expect(new Set(words).size).toBe(words.length)
  })

  test('isMostlyEnglish', () => {
    expect(isMostlyEnglish('I goes to school yesterday.')).toBe(true)
    expect(isMostlyEnglish('我今天去学校')).toBe(false)
    expect(isMostlyEnglish('ok')).toBe(false)
  })

  test('parseJsonObject 兼容代码块与前后废话', () => {
    expect(parseJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(parseJsonObject('结果如下：{"a":"b"} 完毕')).toEqual({ a: 'b' })
    expect(parseJsonObject('not json')).toBeNull()
    expect(parseJsonObject('[1,2]')).toBeNull()
  })

  test('parseWordMap 归一化键并丢弃无效值', () => {
    expect(parseWordMap('{"Apple":"苹果","Run":"  “跑” ","x":3,"":"空"}')).toEqual({ apple: '苹果', run: '跑' })
    expect(parseWordMap('garbage')).toEqual({})
  })

  test('parseSingleMeaning 取第一行并去前缀', () => {
    expect(parseSingleMeaning('释义：银行\n其他')).toBe('银行')
    expect(parseSingleMeaning('"河岸"')).toBe('河岸')
    expect(parseSingleMeaning('')).toBeNull()
  })

  test('parseGrammar', () => {
    const raw = '{"corrections":[{"original":"I goes","corrected":"I went","note":"时态"},{"original":"same","corrected":"same"},{"bad":1}]}'
    expect(parseGrammar(raw)).toEqual([{ original: 'I goes', corrected: 'I went', note: '时态' }])
    expect(parseGrammar('{"corrections":[]}')).toEqual([])
    expect(parseGrammar('oops')).toBeNull()
  })

  test('cleanTranslation', () => {
    expect(cleanTranslation('<<< 你好 >>>')).toBe('你好')
    expect(cleanTranslation('   ')).toBeNull()
  })

  test('LearningCache 合并写入、内容变化失效、序列化与淘汰', () => {
    const c = new LearningCache(2)
    c.update('m1', 'hello', { words: { hello: '你好' } }, 1)
    c.update('m1', 'hello', { translation: '你好', words: { world: '世界' } }, 2)
    const e = c.get('m1', 'hello')!
    expect(e.translation).toBe('你好')
    expect(e.words).toEqual({ hello: '你好', world: '世界' })
    expect(c.get('m1', 'hello changed')).toBeNull()
    c.update('m2', 'a', { translation: 'A' }, 3)
    c.update('m3', 'b', { translation: 'B' }, 4)
    expect(c.size).toBe(2)
    expect(c.get('m1', 'hello')).toBeNull()
    const restored = LearningCache.fromJSON(JSON.parse(JSON.stringify(c.toJSON())))
    expect(restored.get('m3', 'b')?.translation).toBe('B')
    expect(LearningCache.fromJSON({ entries: [null, { foo: 1 }] }).size).toBe(0)
    expect(LearningCache.fromJSON('bad').size).toBe(0)
  })

  test('pickDefaultModel 优先 hejuapi 的 deepseek-flash', () => {
    const chans = [
      { id: 'a', provider: 'openai', baseUrl: 'https://api.openai.com/v1', models: [{ id: 'gpt-5' }, { id: 'deepseek-chat' }] },
      { id: 'b', provider: 'openai', baseUrl: 'https://other.com/v1', models: [{ id: 'deepseek-flash' }] },
      { id: 'c', provider: 'openai', baseUrl: 'https://www.hejuapi.com/v1', models: [{ id: 'deepseek-flash' }] },
      { id: 'd', provider: 'openai', enabled: false, models: [{ id: 'deepseek-flash' }] },
    ]
    expect(pickDefaultModel(chans)).toEqual({ channelId: 'c', modelId: 'deepseek-flash' })
    expect(pickDefaultModel([chans[0]!])).toEqual({ channelId: 'a', modelId: 'deepseek-chat' })
    expect(pickDefaultModel([{ id: 'x', provider: 'openai', models: [{ id: 'gpt-5' }] }])).toBeNull()
  })
})
