// 用 deepseek-flash（hejuapi）把界面中文批量翻成英文 → en.json。可重复运行，只翻缺失项。
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
const keys = JSON.parse(readFileSync('keys.json', 'utf8'))
const out = existsSync('en.json') ? JSON.parse(readFileSync('en.json', 'utf8')) : {}
const todo = keys.map((k) => k.zh).filter((z) => !(z in out))
console.log('todo', todo.length)
const SYS = `You are localizing the user interface of "HAM", an AI assistant desktop & Android app (chat, agent, settings, models/channels, workspaces, skills, MCP, automation, research, backups). Translate each Chinese UI string into natural, concise, professional US English as it would appear in a polished app UI (title case for short menu/button/tab labels, sentence case for sentences).
Rules:
- Keep placeholders like {0}, {1} exactly, and keep any leading/trailing punctuation meaning.
- Keep product/brand names (HAM, Proma, Agent, Chat, MCP, Skills, DeepSeek, API Key, etc.).
- Keep markdown, \`code\`, URLs, file paths, emoji and newlines as-is.
- Chinese punctuation → English punctuation. "（" "）" → " (" ")".
- If a string is a fragment, translate the fragment so it still reads naturally when concatenated.
- Output ONLY a JSON object mapping each id to its English translation.`
const BATCH = 25, CONC = 8
const batches = []
for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH))
let done = 0
async function run(batch, attempt = 0) {
  const input = Object.fromEntries(batch.map((z, i) => [String(i), z]))
  try {
    const r = await fetch('https://www.hejuapi.com/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(180000),
      headers: { Authorization: `Bearer ${process.env.HEJUAPI_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'deepseek-flash', thinking: { type: 'disabled' }, max_tokens: 8192, temperature: 0.2, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: SYS }, { role: 'user', content: JSON.stringify(input) }] }),
    })
    const d = await r.json()
    let c = d.choices?.[0]?.message?.content ?? ''
    c = c.replace(/^```(?:json)?\s*|\s*```$/g, '')
    const obj = JSON.parse(c)
    batch.forEach((z, i) => { const v = obj[String(i)]; if (typeof v === 'string' && v.trim()) out[z] = v })
  } catch (e) {
    if (attempt < 3) return run(batch, attempt + 1)
    console.error('batch failed', e.message)
  }
  done++
  if (done % 10 === 0) { writeFileSync('en.json', JSON.stringify(out, null, 0)); console.log('progress', done, '/', batches.length, Object.keys(out).length) }
}
const queue = [...batches]
await Promise.all(Array.from({ length: CONC }, async () => { while (queue.length) await run(queue.shift()) }))
writeFileSync('en.json', JSON.stringify(out, null, 0))
console.log('done', Object.keys(out).length, '/', keys.length)
