/** v3 截图补充数据：一条含长文本 / 代码块 / 表格 / 泄漏工具文本的 Chat 对话 */
import { connectProma } from '../test/proma-ws.mjs'
const [base = 'http://127.0.0.1:28901', token = 'onboarding-shots-token-0123456789ab'] = process.argv.slice(2)
const c = await connectProma(base, token, 'seed-v3')
const ch = (await c.inv('channel:list')).v.find((x) => x.name === '我的 DeepSeek')
const conv = (await c.inv('chat:create-conversation', '手机排版测试', 'ds-v3', ch.id)).v
await c.inv('chat:send-message', { conversationId: conv.id, userMessage: '手机排版测试：请给我一段长回答、一个代码块和一个表格', messageHistory: [], channelId: ch.id, modelId: 'ds-v3' })
await new Promise((r) => setTimeout(r, 6000))
await c.inv('chat:update-title', conv.id, '手机排版测试')
console.log(JSON.stringify({ layout: conv.id }))
c.close(); process.exit(0)
