/**
 * 内置统计引擎（纯 TypeScript，无需 Python）：表格解析、变量类型推断、描述统计、
 * Pearson 相关、Welch t 检验、单因素方差分析、卡方独立性检验、一元线性回归，以及 SVG 图表规格。
 * 分布函数用正则化不完全 Beta / Gamma（连分式），精度足够做 p 值。
 */
import type { AnalysisDataset, ChartSpec, ColumnSummary, StatTest } from '@proma/shared'

export type Table = { name: string; columns: string[]; rows: (string | number | null)[][] }

// ---------- 解析 ----------
export function parseDelimited(text: string, name: string): Table {
  const src = text.replace(/^\uFEFF/, '')
  const firstLine = src.split(/\r?\n/, 1)[0] ?? ''
  const delim = (firstLine.match(/\t/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? '\t' : (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: string[][] = []
  let row: string[] = [], field = '', q = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (q) {
      if (ch === '"') { if (src[i + 1] === '"') { field += '"'; i++ } else q = false } else field += ch
      continue
    }
    if (ch === '"' && field === '') q = true
    else if (ch === delim) { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; row.push(field); field = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = [] }
    else field += ch
  }
  row.push(field); if (row.some((x) => x.trim() !== '')) rows.push(row)
  const header = (rows.shift() ?? []).map((h, i) => h.trim() || `列${i + 1}`)
  return { name, columns: header, rows: rows.map((r) => header.map((_, i) => cell(r[i]))) }
}

function cell(v: string | undefined): string | number | null {
  if (v === undefined) return null
  const t = v.trim()
  if (t === '' || /^(na|n\/a|nan|null|-)$/i.test(t)) return null
  const n = Number(t.replace(/,(?=\d{3}\b)/g, ''))
  return Number.isFinite(n) && /^[-+]?[\d.,]+(e[-+]?\d+)?%?$/i.test(t) ? n : t
}

export function tableFromObjects(name: string, list: Record<string, unknown>[]): Table {
  const cols = [...new Set(list.flatMap((o) => Object.keys(o)))]
  return { name, columns: cols, rows: list.map((o) => cols.map((c) => { const v = o[c]; return typeof v === 'number' ? v : v == null ? null : cell(String(v)) })) }
}

// ---------- 特殊函数 ----------
function lnGamma(z: number): number {
  const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7]
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z)
  z -= 1
  let x = c[0]!
  for (let i = 1; i < g + 2; i++) x += c[i]! / (z + i)
  const t = z + g + 0.5
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x)
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 300, EPS = 3e-14, FPMIN = 1e-300
  let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - (qab * x) / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d; h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < EPS) break
  }
  void qab
  return h
}

/** 正则化不完全 Beta I_x(a,b) */
export function incBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x))
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b
}

/** 正则化下不完全 Gamma P(a,x) */
export function incGammaP(a: number, x: number): number {
  if (x <= 0) return 0
  if (x < a + 1) {
    let sum = 1 / a, del = sum, ap = a
    for (let n = 0; n < 500; n++) { ap++; del *= x / ap; sum += del; if (Math.abs(del) < Math.abs(sum) * 3e-14) break }
    return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a))
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a); b += 2
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300
    d = 1 / d; const del = d * c; h *= del
    if (Math.abs(del - 1) < 3e-14) break
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h
}

/** 双侧 t 检验 p 值 */
export function tTwoSidedP(t: number, df: number): number { return df > 0 ? incBeta(df / (df + t * t), df / 2, 0.5) : NaN }
/** F 分布右尾 */
export function fRightP(f: number, d1: number, d2: number): number { return f <= 0 ? 1 : incBeta(d2 / (d2 + d1 * f), d2 / 2, d1 / 2) }
/** 卡方右尾 */
export function chiRightP(x: number, df: number): number { return 1 - incGammaP(df / 2, x / 2) }

// ---------- 描述统计 ----------
const mean = (a: number[]): number => a.reduce((s, x) => s + x, 0) / a.length
const variance = (a: number[]): number => { const m = mean(a); return a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) }
function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos)
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo)
}

export function numericColumn(t: Table, i: number): (number | null)[] { return t.rows.map((r) => (typeof r[i] === 'number' ? (r[i] as number) : null)) }

export function summarizeColumn(t: Table, i: number): ColumnSummary {
  const vals = t.rows.map((r) => r[i] ?? null)
  const present = vals.filter((v) => v !== null)
  const nums = present.filter((v): v is number => typeof v === 'number')
  const name = t.columns[i]!
  if (!present.length) return { name, kind: 'empty', n: 0, missing: vals.length }
  const distinct = new Set(present.map(String)).size
  // 数值占比 ≥ 90% 且取值不止两三个 → 数值变量
  if (nums.length / present.length >= 0.9 && (distinct > 5 || nums.length < 6)) {
    const s = [...nums].sort((a, b) => a - b)
    return { name, kind: 'numeric', n: nums.length, missing: vals.length - nums.length, mean: mean(nums), sd: nums.length > 1 ? Math.sqrt(variance(nums)) : 0, median: quantile(s, 0.5), min: s[0], max: s[s.length - 1], q1: quantile(s, 0.25), q3: quantile(s, 0.75) }
  }
  const counts = new Map<string, number>()
  for (const v of present) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1)
  return { name, kind: 'categorical', n: present.length, missing: vals.length - present.length, levels: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([value, count]) => ({ value, count })) }
}

// ---------- 检验 ----------
export function pearson(x: number[], y: number[]): { r: number; p: number; n: number } {
  const n = x.length, mx = mean(x), my = mean(y)
  let sxy = 0, sxx = 0, syy = 0
  for (let i = 0; i < n; i++) { sxy += (x[i]! - mx) * (y[i]! - my); sxx += (x[i]! - mx) ** 2; syy += (y[i]! - my) ** 2 }
  const r = sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0
  const t = r * Math.sqrt((n - 2) / Math.max(1e-12, 1 - r * r))
  return { r, p: n > 2 ? tTwoSidedP(t, n - 2) : NaN, n }
}

export function welchT(a: number[], b: number[]): { t: number; df: number; p: number; d: number } {
  const va = variance(a), vb = variance(b), na = a.length, nb = b.length
  const se = Math.sqrt(va / na + vb / nb)
  const t = (mean(a) - mean(b)) / se
  const df = (va / na + vb / nb) ** 2 / ((va / na) ** 2 / (na - 1) + (vb / nb) ** 2 / (nb - 1))
  const sp = Math.sqrt(((na - 1) * va + (nb - 1) * vb) / (na + nb - 2))
  return { t, df, p: tTwoSidedP(t, df), d: (mean(a) - mean(b)) / sp }
}

export function anova(groups: number[][]): { f: number; df1: number; df2: number; p: number; eta2: number } {
  const all = groups.flat(), gm = mean(all)
  let ssb = 0, ssw = 0
  for (const g of groups) { const m = mean(g); ssb += g.length * (m - gm) ** 2; for (const x of g) ssw += (x - m) ** 2 }
  const df1 = groups.length - 1, df2 = all.length - groups.length
  const f = (ssb / df1) / (ssw / df2)
  return { f, df1, df2, p: fRightP(f, df1, df2), eta2: ssb / (ssb + ssw) }
}

export function chiSquare(table: number[][]): { chi2: number; df: number; p: number; v: number } {
  const rows = table.map((r) => r.reduce((s, x) => s + x, 0)), cols = table[0]!.map((_, j) => table.reduce((s, r) => s + r[j]!, 0)), n = rows.reduce((s, x) => s + x, 0)
  let chi2 = 0
  table.forEach((r, i) => r.forEach((o, j) => { const e = (rows[i]! * cols[j]!) / n; if (e > 0) chi2 += (o - e) ** 2 / e }))
  const df = (table.length - 1) * (cols.length - 1)
  return { chi2, df, p: chiRightP(chi2, df), v: Math.sqrt(chi2 / (n * Math.max(1, Math.min(table.length, cols.length) - 1))) }
}

export function linearRegression(x: number[], y: number[]): { slope: number; intercept: number; r2: number; p: number } {
  const mx = mean(x), my = mean(y)
  let sxy = 0, sxx = 0
  for (let i = 0; i < x.length; i++) { sxy += (x[i]! - mx) * (y[i]! - my); sxx += (x[i]! - mx) ** 2 }
  const slope = sxy / sxx, intercept = my - slope * mx
  const { r, p } = pearson(x, y)
  return { slope, intercept, r2: r * r, p }
}

// ---------- 自动分析 ----------
export interface AutoAnalysis { dataset: AnalysisDataset; tests: StatTest[]; charts: ChartSpec[]; warnings: string[] }

const round = (x: number, d = 4): number => (Number.isFinite(x) ? Number(x.toFixed(d)) : x)

export function analyzeTable(t: Table, maxTests = 12): AutoAnalysis {
  const cols = t.columns.map((_, i) => summarizeColumn(t, i))
  const tests: StatTest[] = [], charts: ChartSpec[] = [], warnings: string[] = []
  if (t.rows.length < 5) warnings.push(`「${t.name}」只有 ${t.rows.length} 行，统计检验的可信度很低`)
  const numIdx = cols.map((c, i) => (c.kind === 'numeric' ? i : -1)).filter((i) => i >= 0)
  const catIdx = cols.map((c, i) => (c.kind === 'categorical' && (c.levels?.length ?? 0) >= 2 && (c.levels?.length ?? 0) <= 8 ? i : -1)).filter((i) => i >= 0)
  let seq = 0
  const id = (): string => `${t.name}-t${++seq}`
  // 两两相关（按 |r| 取前几个）
  const pairs: StatTest[] = []
  for (let a = 0; a < numIdx.length; a++) for (let b = a + 1; b < numIdx.length; b++) {
    const xa = numericColumn(t, numIdx[a]!), xb = numericColumn(t, numIdx[b]!)
    const x: number[] = [], y: number[] = []
    xa.forEach((v, k) => { if (v !== null && xb[k] !== null) { x.push(v); y.push(xb[k]!) } })
    if (x.length < 5) continue
    const r = pearson(x, y)
    pairs.push({ id: id(), kind: 'pearson', label: `${t.columns[numIdx[a]!]} 与 ${t.columns[numIdx[b]!]} 的相关`, variables: [t.columns[numIdx[a]!]!, t.columns[numIdx[b]!]!], statistic: round(r.r), statisticName: 'r', df: r.n - 2, p: round(r.p, 6), n: r.n })
  }
  pairs.sort((p, q) => Math.abs(q.statistic) - Math.abs(p.statistic))
  tests.push(...pairs.slice(0, 4))
  const top = pairs[0]
  if (top) {
    const [vx, vy] = top.variables
    const ix = t.columns.indexOf(vx!), iy = t.columns.indexOf(vy!)
    const x: number[] = [], y: number[] = []
    t.rows.forEach((r) => { if (typeof r[ix] === 'number' && typeof r[iy] === 'number') { x.push(r[ix] as number); y.push(r[iy] as number) } })
    const lr = linearRegression(x, y)
    tests.push({ id: id(), kind: 'linear-regression', label: `${vy} 对 ${vx} 的一元线性回归`, variables: [vx!, vy!], statistic: round(lr.slope), statisticName: 'β', p: round(lr.p, 6), n: x.length, effect: { name: 'R²', value: round(lr.r2) }, note: `截距 ${round(lr.intercept)}` })
    charts.push({ id: `${t.name}-c-scatter`, type: 'scatter', title: `${vx} 与 ${vy}`, xLabel: vx!, yLabel: vy!, data: x.slice(0, 400).map((xv, k) => ({ x: xv, y: y[k]! })) })
  }
  // 分组比较
  for (const ci of catIdx) for (const ni of numIdx) {
    if (tests.length >= maxTests) break
    const groups = new Map<string, number[]>()
    t.rows.forEach((r) => { const g = r[ci], v = r[ni]; if (g !== null && typeof v === 'number') { const k = String(g); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(v) } })
    const gs = [...groups].filter(([, v]) => v.length >= 2)
    if (gs.length < 2) continue
    if (gs.length === 2) {
      const w = welchT(gs[0]![1], gs[1]![1])
      tests.push({ id: id(), kind: 'welch-t', label: `${t.columns[ni]} 在 ${t.columns[ci]}（${gs[0]![0]} vs ${gs[1]![0]}）间的差异`, variables: [t.columns[ci]!, t.columns[ni]!], statistic: round(w.t), statisticName: 't', df: round(w.df, 2), p: round(w.p, 6), n: gs[0]![1].length + gs[1]![1].length, effect: { name: "Cohen's d", value: round(w.d) } })
    } else {
      const a = anova(gs.map(([, v]) => v))
      tests.push({ id: id(), kind: 'anova', label: `${t.columns[ni]} 在 ${t.columns[ci]} 各组间的差异`, variables: [t.columns[ci]!, t.columns[ni]!], statistic: round(a.f), statisticName: 'F', df: [a.df1, a.df2], p: round(a.p, 6), n: gs.reduce((s, [, v]) => s + v.length, 0), effect: { name: 'η²', value: round(a.eta2) } })
    }
    if (!charts.some((c) => c.type === 'box')) {
      charts.push({ id: `${t.name}-c-box`, type: 'box', title: `${t.columns[ni]} 按 ${t.columns[ci]} 分组`, xLabel: t.columns[ci]!, yLabel: t.columns[ni]!, data: gs.map(([label, v]) => { const s = [...v].sort((p, q) => p - q); return { label, min: s[0]!, q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75), max: s[s.length - 1]! } }) })
    }
  }
  if (catIdx.length >= 2 && tests.length < maxTests) {
    const [a, b] = catIdx as [number, number]
    const la = cols[a]!.levels!.map((l) => l.value), lb = cols[b]!.levels!.map((l) => l.value)
    const table = la.map((va) => lb.map((vb) => t.rows.filter((r) => String(r[a]) === va && String(r[b]) === vb).length))
    const c = chiSquare(table)
    if (Number.isFinite(c.chi2)) tests.push({ id: id(), kind: 'chi-square', label: `${t.columns[a]} 与 ${t.columns[b]} 是否独立`, variables: [t.columns[a]!, t.columns[b]!], statistic: round(c.chi2), statisticName: 'χ²', df: c.df, p: round(c.p, 6), n: t.rows.length, effect: { name: "Cramér's V", value: round(c.v) } })
  }
  // 分布图
  const firstNum = numIdx[0]
  if (firstNum !== undefined) {
    const v = numericColumn(t, firstNum).filter((x): x is number => x !== null)
    const min = Math.min(...v), max = Math.max(...v), bins = Math.min(12, Math.max(4, Math.ceil(Math.sqrt(v.length))))
    const w = (max - min) / bins || 1
    const counts = Array.from({ length: bins }, () => 0)
    for (const x of v) counts[Math.min(bins - 1, Math.floor((x - min) / w))]!++
    charts.unshift({ id: `${t.name}-c-hist`, type: 'histogram', title: `${t.columns[firstNum]} 的分布`, xLabel: t.columns[firstNum]!, yLabel: '频数', data: counts.map((value, k) => ({ label: round(min + k * w, 2).toString(), value })) })
  }
  const firstCat = catIdx[0]
  if (firstCat !== undefined) charts.push({ id: `${t.name}-c-bar`, type: 'bar', title: `${t.columns[firstCat]} 各类别数量`, xLabel: t.columns[firstCat]!, yLabel: '数量', data: cols[firstCat]!.levels!.map((l) => ({ label: l.value, value: l.count })) })
  if (!numIdx.length) warnings.push(`「${t.name}」没有可分析的数值列`)
  return { dataset: { name: t.name, rows: t.rows.length, columns: cols }, tests: tests.slice(0, maxTests), charts, warnings }
}
