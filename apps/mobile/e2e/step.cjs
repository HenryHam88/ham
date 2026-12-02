// 交互式探索：复用持久化浏览器配置，执行 STEPS 中的 JS 动作后截图并输出可点击元素文本
const { chromium } = require(process.env.PW_PATH)
const BASE = process.env.BASE || 'http://127.0.0.1:8787'
const OUT = process.env.OUT || '/tmp/pm-shots'
;(async () => {
  const mobile = (process.env.MODE || 'mobile') === 'mobile'
  const ctx = await chromium.launchPersistentContext(`/tmp/pm-profile-${mobile ? 'm' : 'd'}`, { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], locale: 'zh-CN',
    ...(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1400, height: 900 } }) })
  const page = ctx.pages()[0] || await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)) })
  await page.goto(BASE)
  await page.waitForTimeout(2500)
  if (await page.$('.pm-setup')) {
    await page.fill('input[type=password]', process.env.TOKEN || 'test-token-1234567890')
    await page.click('.pm-setup .pm-btn.primary')
    await page.waitForTimeout(5000)
  }
  const steps = require(process.env.STEPS)
  let i = 0
  for (const s of steps) {
    try { await s(page) } catch (e) { console.log('STEP FAIL', i, e.message.split('\n')[0]) }
    await page.waitForTimeout(800)
    await page.screenshot({ path: `${OUT}/${process.env.NAME || 'shot'}-${i}.png` })
    i++
  }
  const texts = await page.$$eval('button, [role=button], a, [role=tab], [role=menuitem]', (els) => els.filter((e) => e.offsetParent).map((e) => (e.innerText || e.getAttribute('aria-label') || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 40)).filter(Boolean))
  console.log('CLICKABLE:', [...new Set(texts)].join(' | '))
  console.log(errors.slice(0, 15).join('\n'))
  await ctx.close()
})()
