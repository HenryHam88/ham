/** 图表规格 → SVG（导出与界面共用；界面另有 React 版本但用同一布局规则） */
import type { ChartSpec } from '@proma/shared'

function esc(s: string): string { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }
const fmt = (n: number): string => (Math.abs(n) >= 1000 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2))

export function chartToSvg(c: ChartSpec, W = 640, H = 360, theme: { fg: string; grid: string; accent: string; bg?: string } = { fg: '#222', grid: '#ddd', accent: '#2563eb' }): string {
  const m = { l: 52, r: 16, t: 28, b: 52 }
  const iw = W - m.l - m.r, ih = H - m.t - m.b
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="sans-serif" font-size="11">`]
  if (theme.bg) parts.push(`<rect width="${W}" height="${H}" fill="${theme.bg}"/>`)
  parts.push(`<text x="${W / 2}" y="16" text-anchor="middle" font-size="13" font-weight="600" fill="${theme.fg}">${esc(c.title)}</text>`)
  let ymin = 0, ymax = 1, xmin = 0, xmax = 1
  if (c.type === 'scatter') {
    const xs = c.data.map((d) => Number(d.x)), ys = c.data.map((d) => Number(d.y))
    xmin = Math.min(...xs); xmax = Math.max(...xs); ymin = Math.min(...ys); ymax = Math.max(...ys)
    const px = (xmax - xmin) * 0.05 || 1, py = (ymax - ymin) * 0.05 || 1
    xmin -= px; xmax += px; ymin -= py; ymax += py
  } else if (c.type === 'box') { ymin = Math.min(...c.data.map((d) => Number(d.min))); ymax = Math.max(...c.data.map((d) => Number(d.max))); const p = (ymax - ymin) * 0.08 || 1; ymin -= p; ymax += p }
  else { ymax = Math.max(1, ...c.data.map((d) => Number(d.value))) * 1.1 }
  const sx = (v: number): number => m.l + ((v - xmin) / (xmax - xmin || 1)) * iw
  const sy = (v: number): number => m.t + ih - ((v - ymin) / (ymax - ymin || 1)) * ih
  for (let i = 0; i <= 4; i++) {
    const v = ymin + ((ymax - ymin) * i) / 4, y = sy(v)
    parts.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}" stroke="${theme.grid}" stroke-width="0.6"/><text x="${m.l - 6}" y="${y + 4}" text-anchor="end" fill="${theme.fg}">${fmt(v)}</text>`)
  }
  if (c.type === 'scatter') {
    for (let i = 0; i <= 4; i++) { const v = xmin + ((xmax - xmin) * i) / 4; parts.push(`<text x="${sx(v)}" y="${m.t + ih + 16}" text-anchor="middle" fill="${theme.fg}">${fmt(v)}</text>`) }
    for (const d of c.data) parts.push(`<circle cx="${sx(Number(d.x)).toFixed(1)}" cy="${sy(Number(d.y)).toFixed(1)}" r="3.2" fill="${theme.accent}" fill-opacity="0.7"/>`)
  } else {
    const n = c.data.length, bw = iw / Math.max(1, n)
    c.data.forEach((d, i) => {
      const cx = m.l + bw * i + bw / 2
      const label = String(d.label ?? '')
      parts.push(`<text x="${cx}" y="${m.t + ih + 16}" text-anchor="middle" fill="${theme.fg}">${esc(label.length > 8 ? label.slice(0, 7) + '…' : label)}</text>`)
      if (c.type === 'box') {
        const w = Math.min(46, bw * 0.5)
        parts.push(`<line x1="${cx}" x2="${cx}" y1="${sy(Number(d.min))}" y2="${sy(Number(d.max))}" stroke="${theme.fg}"/><rect x="${cx - w / 2}" y="${sy(Number(d.q3))}" width="${w}" height="${Math.max(1, sy(Number(d.q1)) - sy(Number(d.q3)))}" fill="${theme.accent}" fill-opacity="0.35" stroke="${theme.accent}"/><line x1="${cx - w / 2}" x2="${cx + w / 2}" y1="${sy(Number(d.median))}" y2="${sy(Number(d.median))}" stroke="${theme.fg}" stroke-width="2"/>`)
      } else {
        const v = Number(d.value), y = sy(v)
        parts.push(`<rect x="${cx - bw * 0.38}" y="${y}" width="${bw * 0.76}" height="${m.t + ih - y}" fill="${theme.accent}" rx="2"/>`)
      }
    })
  }
  parts.push(`<line x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih}" y2="${m.t + ih}" stroke="${theme.fg}" stroke-width="0.8"/>`)
  parts.push(`<text x="${m.l + iw / 2}" y="${H - 10}" text-anchor="middle" fill="${theme.fg}">${esc(c.xLabel)}</text><text transform="translate(14 ${m.t + ih / 2}) rotate(-90)" text-anchor="middle" fill="${theme.fg}">${esc(c.yLabel)}</text>`)
  parts.push('</svg>')
  return parts.join('')
}
