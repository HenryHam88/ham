#!/usr/bin/env node
/** 给联网搜索截图准备数据：几个服务 + 一个自定义接口（需映射才能解析） */
import { connectProma } from './proma-ws.mjs'
const [base, token, mock = 'http://127.0.0.1:18095'] = process.argv.slice(2)
const c = await connectProma(base, token, 'ws-seed')
const inv = async (ch, a) => { const r = await c.inv(ch, a); if (!r.ok) console.log('ERR', ch, r.e?.message); return r.v }
await inv('settings:update', { onboardingCompleted: true, onboardingVersion: 2 })
const sv = (d) => inv('web-services:search-save', d)
await sv({ kind: 'brave', key: 'brave-demo-key', enabled: true })
await sv({ kind: 'searxng', name: '我的 SearXNG', baseUrl: `${mock}/searx`, enabled: true, engines: ['duckduckgo'], categories: ['general'] })
await sv({ kind: 'custom', name: '公司内部搜索', baseUrl: `${mock}/custom/search`, key: 'good-key', enabled: true, custom: { method: 'GET', queryParam: 'q', countParam: 'limit', keyIn: 'bearer', headers: [], map: { results: 'data.items', title: 'name', url: 'href', snippet: 'summary' } } })
await sv({ kind: 'model', name: 'Perplexity sonar', baseUrl: `${mock}/m/v1`, key: 'pk', enabled: false, model: { modelId: 'sonar', extraBody: '' } })
const l = await inv('web-services:search-list')
console.log(JSON.stringify(l.services.map((s) => [s.id, s.name, s.ready, s.enabled])))
c.close(); process.exit(0)
