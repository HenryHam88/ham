#!/usr/bin/env node
/**
 * HAM 图标生成：用无头 Chrome 把 SVG 渲染为各尺寸 PNG（再由 generate-ham-icons.py 生成 .ico/.icns/安卓 mipmap）。
 * 用法：node scripts/generate-ham-icons.mjs <输出目录>
 */
import { chromium } from '/workspace/tools/pw/node_modules/playwright-core/index.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'

const out = process.argv[2] || '/tmp/ham-icons'
mkdirSync(out, { recursive: true })

/** HAM 标志：两根圆角立柱 + 横梁组成的 H，横梁上方一颗四角星（Agent 的“火花”） */
function mark(fg, accent) {
  return `
    <rect x="300" y="290" width="120" height="444" rx="60" fill="${fg}"/>
    <rect x="604" y="290" width="120" height="444" rx="60" fill="${fg}"/>
    <rect x="330" y="482" width="364" height="104" rx="52" fill="${fg}"/>
    <path d="M512 262 C522 330 540 348 600 358 C540 368 522 386 512 452 C502 386 484 368 424 358 C484 348 502 330 512 262 Z" fill="${accent}"/>`
}

function icon({ bg, fg, accent, bleed = false, extra = '' }) {
  const defs = typeof bg === 'object' ? `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">${bg.map((c, i) => `<stop offset="${i / (bg.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient></defs>` : ''
  const fill = typeof bg === 'object' ? 'url(#g)' : bg
  const body = bleed ? `<rect width="1024" height="1024" fill="${fill}"/>` : `<rect x="100" y="100" width="824" height="824" rx="186" fill="${fill}"/>`
  // 立柱 + 星芒按 824 方块居中（标志原始坐标就是 1024 画布居中）
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${defs}${body}${extra}<g>${mark(fg, accent)}</g></svg>`
}

export const MAIN = { bg: ['#3B4BDB', '#1E1B4B'], fg: '#FFFFFF', accent: '#FBBF24' }
const VARIANTS = {
  black: { bg: '#0A0A0A', fg: '#FFFFFF', accent: '#9D9D9D' },
  white: { bg: '#FFFFFF', fg: '#111111', accent: '#717171', extra: '<rect x="101" y="101" width="822" height="822" rx="185" fill="none" stroke="#E5E5E5" stroke-width="2"/>' },
  blue: { bg: '#1A306C', fg: '#D2EDFF', accent: '#7DB7FF' },
  purple: { bg: '#441984', fg: '#E4D7F7', accent: '#B69BDE' },
  gradient: { bg: ['#285CF0', '#7C3AED'], fg: '#FFFFFF', accent: '#E2DFFE' },
  transparent: { bg: '#E9E9E9', fg: '#4A4A4A', accent: '#9D9D9D' },
  coral: { bg: '#FE6F5E', fg: '#FFF1EE', accent: '#FED9D1' },
  'veri-peri': { bg: '#666AA9', fg: '#F2F1FA', accent: '#E3E2F2' },
  'viva-magenta': { bg: '#AF2443', fg: '#FBEFF0', accent: '#F7E3E4' },
  'mocha-mousse': { bg: '#A2745D', fg: '#FBF3E6', accent: '#ECDAB6' },
  emerald: { bg: '#029271', fg: '#EAF7F3', accent: '#C0E6DB' },
  '8bit': { bg: '#00001C', fg: '#CDFF00', accent: '#FF3EA5' },
  cyberpunk: { bg: ['#0F051E', '#152B5A'], fg: '#00F0FF', accent: '#FF2BD6' },
  futuristic: { bg: ['#5B5A56', '#393834'], fg: '#E8E8F0', accent: '#8F86D9' },
}

const jobs = [['icon', MAIN], ['icon-bleed', { ...MAIN, bleed: true }], ...Object.entries(VARIANTS).map(([k, v]) => [`ham-${k}`, v])]
// 前景层（安卓自适应图标：透明背景，标志缩到 66% 安全区）
const fgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><g transform="translate(512 512) scale(0.78) translate(-512 -498)">${mark('#FFFFFF', '#FBBF24')}</g></svg>`
// 单色模板（托盘 / 通知栏）：白色剪影
const tplSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><g transform="translate(512 512) scale(1.45) translate(-512 -498)">${mark('#FFFFFF', '#FFFFFF')}</g></svg>`
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, deviceScaleFactor: 2 })
async function render(name, svg) {
  writeFileSync(`${out}/${name}.svg`, svg)
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)
  await page.screenshot({ path: `${out}/${name}.png`, omitBackground: true, clip: { x: 0, y: 0, width: 1024, height: 1024 } })
}
for (const [name, v] of jobs) await render(name, icon(v))
await render('adaptive-foreground', fgSvg)
await render('template', tplSvg)
await browser.close()
console.log('ok', out)
