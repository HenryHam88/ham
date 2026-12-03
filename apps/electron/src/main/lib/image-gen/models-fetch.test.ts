import { describe, expect, test } from 'bun:test'
import { fetchImageModels, modelsUrls } from './models-fetch'
import type { FetchFn } from './providers'

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
const fn = (h: (url: string, init?: RequestInit) => Response | Promise<Response>, calls: string[] = []): FetchFn => (async (u: string, i?: RequestInit) => { calls.push(String(u)); return h(String(u), i) }) as unknown as FetchFn

describe('fetchImageModels', () => {
  test('custom provider: GET {base}/models with the bearer key, image models first and tagged', async () => {
    const calls: string[] = []; let auth = ''
    const r = await fetchImageModels({ provider: 'custom', baseUrl: 'https://api.x.com/v1/', apiKey: 'sk-1' },
      fn((_u, i) => { auth = String((i?.headers as Record<string, string>).Authorization); return json({ data: [{ id: 'gpt-4o' }, { id: 'flux-dev' }] }) }, calls))
    expect(calls).toEqual(['https://api.x.com/v1/models'])
    expect(auth).toBe('Bearer sk-1')
    expect(r.success).toBe(true); expect(r.fallback).toBe(false)
    expect(r.models.map((x) => [x.id, x.isImage])).toEqual([['flux-dev', true], ['gpt-4o', false]])
    expect(r.message).toContain('1 个是生图模型')
  })
  test('dashscope uses the compatible-mode models endpoint; chat-only list gets preset image models added', async () => {
    const calls: string[] = []
    const r = await fetchImageModels({ provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com', apiKey: 'k' }, fn(() => json({ data: [{ id: 'qwen-max' }] }), calls))
    expect(calls[0]).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/models')
    expect(r.success).toBe(true); expect(r.fallback).toBe(true)
    expect(r.models[0]!.isImage).toBe(true)
    expect(r.models.some((x) => x.id === 'qwen-max')).toBe(true)
    expect(r.message).toContain('没有识别出生图模型')
  })
  test('404 / no list endpoint → preset fallback with a clear message', async () => {
    const r = await fetchImageModels({ provider: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'k' }, fn(() => new Response('nf', { status: 404 })))
    expect(r.success).toBe(false); expect(r.fallback).toBe(true)
    expect(r.models.map((x) => x.id)).toContain('cogview-4')
    expect(r.message).toContain('没有模型列表接口')
  })
  test('401 stops immediately with an auth message; custom provider has no preset → empty list, manual hint', async () => {
    const calls: string[] = []
    const r = await fetchImageModels({ provider: 'custom', baseUrl: 'https://a/v1', apiKey: 'bad' }, fn(() => new Response('no', { status: 401 }), calls))
    expect(calls.length).toBe(1)
    expect(r.models).toEqual([]); expect(r.fallback).toBe(false)
    expect(r.message).toContain('API Key 无效'); expect(r.message).toContain('手动添加')
  })
  test('network error and invalid JSON are reported', async () => {
    const a = await fetchImageModels({ provider: 'custom', baseUrl: 'https://a/v1', apiKey: 'k' }, fn(() => { throw new Error('ECONNREFUSED') }))
    expect(a.message).toContain('无法连接：ECONNREFUSED')
    const b = await fetchImageModels({ provider: 'custom', baseUrl: 'https://a/v1', apiKey: 'k' }, fn(() => new Response('<html>', { status: 200 })))
    expect(b.message).toContain('不是有效的 JSON')
  })
  test('missing base url / key are explained without any request', async () => {
    const calls: string[] = []
    expect((await fetchImageModels({ provider: 'custom', baseUrl: ' ', apiKey: 'k' }, fn(() => json({}), calls))).message).toContain('API 地址')
    expect((await fetchImageModels({ provider: 'ark', baseUrl: 'https://a', apiKey: '' }, fn(() => json({}), calls))).message).toContain('API Key')
    expect(calls).toEqual([])
  })
  test('siliconflow tries the text-to-image filter first', () => {
    expect(modelsUrls('siliconflow', 'https://api.siliconflow.cn/v1')[0]).toBe('https://api.siliconflow.cn/v1/models?sub_type=text-to-image')
  })
})
