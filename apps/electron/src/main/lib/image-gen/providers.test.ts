import { describe, expect, test } from 'bun:test'
import { collectImageRefs, generateImages, ImageGenError, type FetchFn } from './providers'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })

function mock(handler: (url: string, init?: RequestInit) => Response): { fn: FetchFn; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  return { calls, fn: (async (u: string, init?: RequestInit) => { calls.push({ url: String(u), init }); return handler(String(u), init) }) as unknown as FetchFn }
}
const noSleep = async () => {}

describe('generateImages', () => {
  test('ark returns b64 and only sends the prompt', async () => {
    const m = mock(() => json({ data: [{ b64_json: PNG.toString('base64') }] }))
    const imgs = await generateImages({ provider: 'ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/', apiKey: 'k', model: 'doubao-seedream-4-0-250828', prompt: 'a cat' }, { fetchFn: m.fn })
    expect(m.calls[0].url).toBe('https://ark.cn-beijing.volces.com/api/v3/images/generations')
    const body = JSON.parse(String(m.calls[0].init?.body))
    expect(body.prompt).toBe('a cat')
    expect(body.messages).toBeUndefined()
    expect(imgs[0].mimeType).toBe('image/png')
  })

  test('siliconflow URL is downloaded immediately', async () => {
    const m = mock((url) => url.includes('cdn') ? new Response(PNG, { headers: { 'content-type': 'image/png' } }) : json({ images: [{ url: 'https://cdn.example.com/x.png' }] }))
    const imgs = await generateImages({ provider: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', apiKey: 'k', model: 'Kwai-Kolors/Kolors', prompt: 'p' }, { fetchFn: m.fn })
    expect(m.calls).toHaveLength(2)
    expect(JSON.parse(String(m.calls[0].init?.body)).image_size).toBe('1024x1024')
    expect(imgs[0].data.equals(PNG)).toBe(true)
  })

  test('dashscope async: submit with header, poll until SUCCEEDED', async () => {
    let polls = 0
    const m = mock((url) => {
      if (url.endsWith('/image-synthesis')) return json({ output: { task_id: 't1', task_status: 'PENDING' } })
      if (url.includes('/api/v1/tasks/t1')) { polls++; return json({ output: polls < 3 ? { task_status: 'RUNNING' } : { task_status: 'SUCCEEDED', results: [{ url: 'https://oss.example.com/a.png' }] } }) }
      return new Response(PNG, { headers: { 'content-type': 'image/png' } })
    })
    const imgs = await generateImages({ provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com', apiKey: 'k', model: 'qwen-image', prompt: 'p' }, { fetchFn: m.fn, sleep: noSleep })
    expect((m.calls[0].init?.headers as Record<string, string>)['X-DashScope-Async']).toBe('enable')
    expect(polls).toBe(3)
    expect(imgs).toHaveLength(1)
  })

  test('dashscope falls back to image-generation endpoint on 400', async () => {
    const m = mock((url) => {
      if (url.endsWith('/image-synthesis')) return json({ code: 'InvalidParameter', message: 'Model not exist.' }, 400)
      if (url.endsWith('/image-generation/generation')) return json({ output: { task_id: 't2' } })
      if (url.includes('/tasks/t2')) return json({ output: { task_status: 'SUCCEEDED', choices: [{ message: { content: [{ image: 'https://oss.example.com/b.png' }] } }] } })
      return new Response(PNG)
    })
    const imgs = await generateImages({ provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', apiKey: 'k', model: 'wan2.7-image', prompt: 'p' }, { fetchFn: m.fn, sleep: noSleep })
    expect(JSON.parse(String(m.calls[1].init?.body)).input.messages[0].content[0].text).toBe('p')
    expect(imgs).toHaveLength(1)
  })

  test('dashscope task failure with moderation code is a refusal', async () => {
    const m = mock((url) => url.includes('/tasks/') ? json({ output: { task_status: 'FAILED', code: 'DataInspectionFailed', message: 'Input data may contain inappropriate content.' } }) : json({ output: { task_id: 't3' } }))
    const p = generateImages({ provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com', apiKey: 'k', model: 'qwen-image', prompt: 'p' }, { fetchFn: m.fn, sleep: noSleep })
    await expect(p).rejects.toMatchObject({ code: 'refused' })
  })

  test('polling times out', async () => {
    const m = mock((url) => url.includes('/tasks/') ? json({ output: { task_status: 'RUNNING' } }) : json({ output: { task_id: 't4' } }))
    const p = generateImages({ provider: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com', apiKey: 'k', model: 'qwen-image', prompt: 'p' }, { fetchFn: m.fn, timeoutMs: 50, sleep: (ms) => new Promise((r) => setTimeout(r, 20)) })
    await expect(p).rejects.toMatchObject({ code: 'timeout' })
  })

  test('401 is an auth error; missing key is a config error', async () => {
    const m = mock(() => json({ error: { message: 'invalid api key' } }, 401))
    await expect(generateImages({ provider: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'k', model: 'cogview-4', prompt: 'p' }, { fetchFn: m.fn })).rejects.toMatchObject({ code: 'auth' })
    await expect(generateImages({ provider: 'openai', baseUrl: 'https://x', apiKey: '', model: 'm', prompt: 'p' }, { fetchFn: m.fn })).rejects.toBeInstanceOf(ImageGenError)
  })

  test('content policy 400 is a refusal', async () => {
    const m = mock(() => json({ error: { code: 'content_policy_violation', message: 'rejected' } }, 400))
    await expect(generateImages({ provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-image-1', prompt: 'p' }, { fetchFn: m.fn })).rejects.toMatchObject({ code: 'refused' })
  })

  test('collectImageRefs handles shapes', () => {
    expect(collectImageRefs({ data: [{ url: 'u' }, { b64_json: 'b' }] })).toEqual([{ url: 'u' }, { b64: 'b' }])
  })
})
