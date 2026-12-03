import { describe, expect, test } from 'bun:test'
import {
  describeImageTool, isImageModelId, listEnabledImageModels, mergeFetchedModels, migrateImageConfig, parseModelsResponse,
  resolveDefaultImageModel, resolveRequestedImageModel, ImageModelResolveError, type ImageConfigStored, type ImageChannelStored,
} from './config-core'

const ch = (over: Partial<ImageChannelStored> & { id: string }): ImageChannelStored => ({
  name: over.id, provider: 'custom', baseUrl: 'http://x/v1', apiKey: 'enc', enabled: true, models: [], createdAt: 1, ...over,
})
const m = (id: string, enabled = true) => ({ id, name: id, enabled, source: 'manual' as const })

describe('migrateImageConfig (android.6 → android.7)', () => {
  test('single model field becomes an enabled model, default carried over, nothing lost', () => {
    const cfg = { channels: [
      { id: 'a', name: 'A', provider: 'dashscope', baseUrl: 'u', apiKey: 'k1', model: 'wan2.7-image', createdAt: 1 },
      { id: 'b', name: 'B', provider: 'ark', baseUrl: 'u2', apiKey: '', reuseChannelId: 'chat1', model: 'doubao-seedream-4-0-250828', createdAt: 2 },
    ], defaultChannelId: 'b' } as unknown as ImageConfigStored
    expect(migrateImageConfig(cfg)).toBe(true)
    expect(cfg.channels[0]!.models).toEqual([{ id: 'wan2.7-image', name: 'wan2.7-image', enabled: true, source: 'preset' }])
    expect(cfg.channels[0]!.enabled).toBe(true)
    expect(cfg.channels[0]!.apiKey).toBe('k1')
    expect(cfg.channels[1]!.reuseChannelId).toBe('chat1')
    expect(cfg.channels[1]!.model).toBe('doubao-seedream-4-0-250828')
    expect(cfg.defaultModel).toEqual({ channelId: 'b', modelId: 'doubao-seedream-4-0-250828' })
  })
  test('idempotent; empty config; missing default channel falls back to first', () => {
    const cfg = { channels: [{ id: 'a', provider: 'zhipu', model: 'cogview-4' }], defaultChannelId: 'gone' } as unknown as ImageConfigStored
    migrateImageConfig(cfg)
    expect(cfg.defaultModel).toEqual({ channelId: 'a', modelId: 'cogview-4' })
    expect(migrateImageConfig(cfg)).toBe(false)
    const empty = {} as ImageConfigStored
    migrateImageConfig(empty)
    expect(empty.channels).toEqual([])
    expect(empty.defaultModel).toBeUndefined()
  })
})

describe('image model detection / list parsing', () => {
  test('detects image models by id', () => {
    for (const id of ['doubao-seedream-4-0-250828', 'wan2.7-image', 'wanx2.1-t2i-turbo', 'black-forest-labs/FLUX.1-schnell', 'Kwai-Kolors/Kolors', 'cogview-4', 'gpt-image-1', 'dall-e-3', 'Qwen/Qwen-Image', 'stable-diffusion-xl', 'sdxl-turbo', 'imagen-4.0', 'sd3-medium'])
      expect(isImageModelId(id)).toBe(true)
    for (const id of ['gpt-4o', 'deepseek-chat', 'qwen-max', 'text-embedding-3-small', 'qwen-vl-max', 'glm-4', 'claude-sonnet-4'])
      expect(isImageModelId(id)).toBe(false)
  })
  test('parses OpenAI / bare array / models:[] and sorts image models first', () => {
    const r = parseModelsResponse({ data: [{ id: 'gpt-4o' }, { id: 'dall-e-3' }, { id: 'gpt-4o' }, { id: 'flux-dev' }] })
    expect(r.map((x) => x.id)).toEqual(['dall-e-3', 'flux-dev', 'gpt-4o'])
    expect(r.map((x) => x.isImage)).toEqual([true, true, false])
    expect(parseModelsResponse(['a', 'wanx-v1']).map((x) => x.id)).toEqual(['wanx-v1', 'a'])
    expect(parseModelsResponse({ models: [{ name: 'models/imagen-3' }] })[0]!.id).toBe('imagen-3')
    expect(parseModelsResponse({ nope: 1 })).toEqual([])
    expect(parseModelsResponse(null)).toEqual([])
  })
  test('merge keeps manual entries and enabled state; new ones start disabled', () => {
    const prev = [m('keep-manual'), { id: 'old', name: 'old', enabled: true, source: 'fetched' as const }, { id: 'gone', name: 'gone', enabled: true, source: 'fetched' as const }]
    const merged = mergeFetchedModels(prev, [{ id: 'old', name: 'old', isImage: false }, { id: 'new', name: 'new', isImage: true }])
    expect(merged.map((x) => [x.id, x.enabled])).toEqual([['keep-manual', true], ['old', true], ['new', false]])
  })
})

describe('enabled models / default / requested model', () => {
  const cfg = (): ImageConfigStored => ({
    channels: [
      ch({ id: 'a', name: '百炼', models: [m('wan2.7-image'), m('qwen-image', false)] }),
      ch({ id: 'b', name: '硅基', models: [m('Kolors'), m('wan2.7-image')] }),
      ch({ id: 'c', name: '关着的', enabled: false, models: [m('flux-dev')] }),
    ],
    defaultModel: { channelId: 'b', modelId: 'Kolors' },
  })
  test('disabled configs and models are never listed; duplicate ids get the config name', () => {
    const l = listEnabledImageModels(cfg())
    expect(l.map((x) => x.label)).toEqual(['wan2.7-image @ 百炼', 'Kolors', 'wan2.7-image @ 硅基'])
    expect(l.some((x) => x.model.id === 'flux-dev' || x.model.id === 'qwen-image')).toBe(false)
  })
  test('default honours the selection; falls back (flagged) when it was disabled', () => {
    expect(resolveDefaultImageModel(cfg()).resolved?.model.id).toBe('Kolors')
    const c = cfg(); c.channels[1]!.models[0]!.enabled = false
    const r = resolveDefaultImageModel(c)
    expect(r.fellBack).toBe(true)
    expect(r.resolved?.channel.id).toBe('a')
  })
  test('requested model by id / label / config-qualified name, case-insensitive', () => {
    expect(resolveRequestedImageModel(cfg(), undefined).model.id).toBe('Kolors')
    expect(resolveRequestedImageModel(cfg(), 'kolors').channel.id).toBe('b')
    expect(resolveRequestedImageModel(cfg(), 'wan2.7-image @ 硅基').channel.id).toBe('b')
    expect(resolveRequestedImageModel(cfg(), '百炼/wan2.7-image').channel.id).toBe('a')
    // ambiguous bare id → prefers the default's config, else the first
    expect(resolveRequestedImageModel(cfg(), 'wan2.7-image').channel.id).toBe('b')
  })
  test('requesting a disabled / unknown model fails clearly and lists the options', () => {
    expect(() => resolveRequestedImageModel(cfg(), 'flux-dev')).toThrow(ImageModelResolveError)
    expect(() => resolveRequestedImageModel(cfg(), 'qwen-image')).toThrow(/可用：.*Kolors/)
  })
  test('nothing enabled → clear error (empty vs all-disabled)', () => {
    expect(() => resolveRequestedImageModel({ channels: [] }, undefined)).toThrow(/还没有配置/)
    const c = cfg(); c.channels.forEach((x) => { x.enabled = false })
    expect(() => resolveRequestedImageModel(c, undefined)).toThrow(/没有已启用/)
  })
  test('tool description lists enabled models and the default', () => {
    const d = describeImageTool(cfg())
    expect(d.enabledLabels).toEqual(['wan2.7-image @ 百炼', 'Kolors', 'wan2.7-image @ 硅基'])
    expect(d.defaultLabel).toBe('Kolors')
    expect(d.modelHint).toContain('Kolors')
    expect(describeImageTool({ channels: [] }).enabledLabels).toEqual([])
  })
})
