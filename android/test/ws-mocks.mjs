#!/usr/bin/env node
/** 联网搜索宿主验证用 mock：自定义接口 / SearXNG / 联网模型（Perplexity 风格）。用法：node ws-mocks.mjs [port] */
import http from 'node:http'
const port = Number(process.argv[2] || 18095)
const results = [
  { title: 'Proma — 本地优先的 AI 助手', link: 'https://proma.example/home', desc: 'Proma 是一个本地优先、可在手机上运行的 AI Agent 应用。' },
  { title: 'Proma 安卓版发布说明', link: 'https://proma.example/android', desc: '内置 Node 内核，支持联网搜索与科研模式。' },
  { title: 'Proma AI 文档', link: 'https://proma.example/docs', desc: '快速上手与配置指南。' },
]
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    if (u.pathname === '/custom/search') {
      if ((req.headers.authorization || '') !== 'Bearer good-key') return json(res, 401, { error: 'bad key' })
      return json(res, 200, { data: { items: results.map((r) => ({ name: r.title, href: r.link, summary: r.desc })) } })
    }
    if (u.pathname === '/searx/config') return json(res, 200, { engines: [{ name: 'duckduckgo', categories: ['general'], enabled: true }, { name: 'bing', categories: ['general'], enabled: true }, { name: 'wikipedia', categories: ['general'], enabled: true }, { name: 'github', categories: ['it'], enabled: true }, { name: 'arxiv', categories: ['science'], enabled: false }], categories: ['general', 'images', 'it', 'science', 'news'] })
    if (u.pathname === '/searx/search') return json(res, 200, { results: results.map((r) => ({ title: r.title, url: r.link, content: r.desc })) })
    if (u.pathname === '/m/v1/models') return json(res, 200, { data: [{ id: 'sonar' }, { id: 'sonar-pro' }, { id: 'sonar-reasoning' }] })
    if (u.pathname === '/m/v1/chat/completions') return json(res, 200, { choices: [{ message: { content: 'Proma 是一个本地优先的 AI 助手 [1]。' } }], search_results: results.map((r) => ({ title: r.title, url: r.link, snippet: r.desc })) })
    json(res, 404, { error: 'nf' })
  })
}).listen(port, '127.0.0.1', () => console.log('ws mocks on', port))
