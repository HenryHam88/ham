/**
 * 科研模式的模拟模型：按提示词里的特征返回脚本化 JSON。
 * 故意制造三类问题让核查去抓：
 *  ① 正文引用文献库里不存在的键 [@ghost2021soil]
 *  ② 写作模型提出一篇「库外经典文献」，DOI 与标题都是编造的（10.9999/fake.2019.42）
 *  ③ 一个来源里没有的数字（「准确率提升 37.5%」）
 */
const rewriteRounds = new Map<string, number>()

export function mockResearchReply(system: string, prompt: string): string {
  const all = `${system}\n${prompt}`
  // android.8 子代理内核的质检代理（RESEARCH_QA_RUBRIC）：绝对化、无出处的结论打回
  if (all.includes('strict quality reviewer')) {
    const bad = /总能胜出/.test(prompt)
    return JSON.stringify(bad
      ? { verdict: 'fail', checks: { on_task: true, no_fabrication: false, format: true }, reasons: ['「集成方法总能胜出」是绝对化结论，文献库里没有支持它的文献，删掉或改成有出处的表述'] }
      : { verdict: 'pass', checks: { on_task: true, no_fabrication: true, format: true }, reasons: [] })
  }
  if (all.includes('界定成可检索')) return JSON.stringify({ title: '深度学习作物估产研究', questions: ['深度学习模型在作物估产中比传统方法好多少？', '遥感与气象数据融合有什么作用？', '模型的不确定性与可解释性如何？'], scope: '2015 年以后、田块到县级尺度的作物产量预测', keywords: ['crop yield', 'deep learning', 'remote sensing', 'yield prediction', 'uncertainty'], queries: ['crop yield prediction deep learning', 'remote sensing crop yield', 'yield prediction uncertainty', 'explainable yield forecasting'], exclusions: ['畜牧业'] })
  if (all.includes('更宽泛或换角度')) return JSON.stringify({ queries: ['agricultural yield machine learning', 'crop yield forecasting'] })
  if (all.includes('文献筛选员')) {
    const ids = [...prompt.matchAll(/^\[([^\]]+)\] (.+?) \(/gm)].map((m) => ({ id: m[1]!, title: m[2]! }))
    return JSON.stringify({ items: ids.map((x) => ({ id: x.id, relevance: /yield|crop/i.test(x.title) ? 8 : 2, include: /yield|crop/i.test(x.title), reason: /yield|crop/i.test(x.title) ? '直接研究作物估产' : '与课题无关' })) })
  }
  if (all.includes('论文阅读助手')) {
    const nums = (prompt.match(/\d+(?:\.\d+)?%?/g) ?? []).filter((n) => !/^(19|20)\d\d$/.test(n)).slice(0, 2)
    return JSON.stringify({ keyPoints: ['提出了一种估产方法', '使用了多源数据'], method: '深度学习模型', findings: `主要结果${nums.length ? `：${nums.join('、')}` : '见摘要'}`, limitations: '数据区域有限', relevanceNote: '与估产直接相关' })
  }
  if (all.includes('这组文献按主题归纳')) return '分组小结：模型 [@khaki2020cnn] …'
  if (all.includes('研究空白，并提出')) {
    const keys = [...prompt.matchAll(/\[@([^\]]+)\]/g)].map((m) => m[1]!)
    const k = (i: number): string => keys[i % Math.max(1, keys.length)] ?? 'none'
    return '```json\n' + JSON.stringify({ themes: [{ name: '深度学习模型', summary: `CNN、RNN 是主流 [@${k(0)}]`, citeKeys: [k(0), k(1)] }, { name: '数据融合', summary: `遥感与气象融合提升精度 [@${k(2)}]`, citeKeys: [k(2)] }], stateOfField: `深度学习已成为作物估产的主流方法 [@${k(0)}; @${k(1)}]，融合多源数据普遍有益 [@${k(2)}]。`, disagreements: [{ topic: '可解释性', positions: [{ claim: '解释在不同模型间不一致', citeKeys: [k(3)] }] }], gaps: [{ text: '数据稀缺地区的迁移能力', citeKeys: [k(4)] }, { text: '不确定性量化很少被报告', citeKeys: [k(5)] }], ideas: [{ title: '少样本迁移估产', rationale: '面向数据稀缺地区', gaps: [1], novelty: 4, feasibility: 4 }, { title: '带置信区间的估产模型', rationale: '用保形预测量化不确定性', gaps: [2], novelty: 3, feasibility: 5 }, { title: '可解释估产', rationale: '用 SHAP 统一解释', gaps: [2], novelty: 3, feasibility: 3 }] }) + '\n```'
  }
  if (all.includes('可执行的研究方案')) return JSON.stringify({ title: prompt.match(/选定想法：(.+?) ——/)?.[1] ?? '方案', hypotheses: ['H1：方法 A 优于基线', 'H2：降雨与产量正相关'], methods: '对照实验与交叉验证', data: '公开县级产量数据与 MODIS', risks: ['数据缺失：用插补'], timeline: '6 个月', expectedOutcomes: '一套可复用的估产流程' })
  if (all.includes('基金评审专家')) return JSON.stringify({ novelty: prompt.includes('置信区间') ? 3 : 4, feasibility: prompt.includes('置信区间') ? 5 : 4, evidence: 4, risk: 2, comment: '设计合理' })
  if (all.includes('统计顾问')) { const r = prompt.match(/"statistic":(-?[\d.]+)/)?.[1] ?? '0'; return `降雨与产量的相关系数为 ${r}，支持 H2，但样本量有限，相关不等于因果。` }
  if (all.includes('一个章节')) {
    const base = JSON.parse(mockSection(prompt)) as { content: string; extraReferences: unknown[] }
    // 返工轮次：每轮补一句不同的话（真实模型也不会逐字重复），避免同一请求被看门狗判成原地打转；
    // 有问题的句子（编造引用、存疑数字）故意保留，让后面的核查阶段仍能抓到
    const fix = prompt.match(/之前的版本有问题，需要重写：\n([\s\S]*?)\n\n请写/)?.[1]
    if (fix) {
      const k = (prompt.match(/请写「(.+?)」这一节/)?.[1] ?? '') + fix
      const round = (rewriteRounds.get(k) ?? 0) + 1
      rewriteRounds.set(k, round)
      const key = [...prompt.matchAll(/^\[@([^\]]+)\]/gm)].map((m) => m[1]!)[round % 2] ?? 'x'
      const extra = ['融合遥感与气象数据的模型在多数研究中表现更稳定', '样本有限时需要谨慎解读这些结果', '模型的可解释性与不确定性也越来越受关注'][(round - 1) % 3]
      base.content += ` 第 ${round} 轮修订补充：${extra} [@${key}]。`
    }
    return JSON.stringify(base)
  }
  if (all.includes('写一段 150-250 字的摘要')) return '本文综述了深度学习在作物估产中的应用，归纳了主要方法、数据融合与不确定性问题，并指出了未来方向。'
  if (all.includes('科研质检员')) {
    const items = [...prompt.matchAll(/### (\S+)\n标准：.*\n句子：(.*)\n证据：\n([\s\S]*?)(?=\n### |\s*$)/g)].map((m) => ({ id: m[1]!, text: m[2]!, ev: m[3]! }))
    return JSON.stringify({ items: items.map((it) => {
      const nums = (it.text.replace(/\[@[^\]]+\]/g, '').match(/\d+(?:\.\d+)?%/g) ?? [])
      const numsOk = nums.every((n) => it.ev.includes(n))
      const pass = numsOk && !/土壤微生物|总能胜出/.test(it.text) && it.ev.trim() !== '（无）'
      return pass ? { id: it.id, pass: true, reason: '证据支持' } : { id: it.id, pass: false, reason: numsOk ? '证据中没有这一结论' : `证据中找不到数字 ${nums.join('、')}`, fixed: it.text.replace(/把准确率提升了 \d+(\.\d+)?%/, '提升了准确率') }
    }) })
  }
  if (all.includes('从这篇论文开头提取元数据')) return JSON.stringify({ title: 'Uncertainty quantification for agricultural yield models', authors: ['Maria Garcia'], year: 2021, doi: '10.1016/j.agsy.2021.103100', abstract: 'We propose conformal prediction intervals for yield models.', keyPoints: ['保形预测'], method: '保形预测', findings: '点估计导致过度自信', limitations: '单一作物', relevanceNote: '不确定性' })
  return 'Mock 回复'
}

/** 首轮章节内容（含故意埋下的编造引用与存疑数字） */
function mockSection(prompt: string): string {
    const keys = [...prompt.matchAll(/^\[@([^\]]+)\]/gm)].map((m) => m[1]!)
    const heading = prompt.match(/请写「(.+?)」这一节/)?.[1] ?? ''
    const k0 = keys[0] ?? 'x', k1 = keys[1] ?? k0
    if (heading === '研究现状' || heading === 'State of the Art') {
      return JSON.stringify({ content: `深度学习已广泛用于作物估产 [@${k0}]。CNN-RNN 框架在美国玉米带的误差约为平均产量的 9% [@khaki2020cnn]。有研究认为土壤微生物决定了一半以上的产量差异 [@ghost2021soil]。经典工作表明集成方法总能胜出 [@smith2019ensemble]。`, extraReferences: [{ key: 'smith2019ensemble', title: 'Ensemble learning always wins in agronomy', authors: ['John Smith'], year: 2019, doi: '10.9999/fake.2019.42' }] })
    }
    if (heading === '主要争议与分歧' || heading === 'Debates and Disagreements') return JSON.stringify({ content: `可解释性方法在不同模型间给出的结论并不一致 [@${k1}]。另有研究称融合模型把准确率提升了 37.5% [@${k0}]。`, extraReferences: [] })
    return JSON.stringify({ content: `本节讨论${heading}。已有研究为这一问题提供了基础 [@${k0}]，并指出了数据方面的局限 [@${k1}]。`, extraReferences: [] })
}
