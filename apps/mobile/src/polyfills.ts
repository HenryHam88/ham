/**
 * 旧版系统 WebView 兼容层（最低支持 Chromium 83：Android 10/11 出厂 WebView、未接入 Play 更新的国产 ROM）。
 * 只补“缺了就会让界面白屏”的运行时 API；语法层面由 vite build.target=chrome83 转译。
 * 必须作为入口的第一个 import。
 */
import 'core-js/modules/es.array.at'
import 'core-js/modules/es.string.at-alternative'
import 'core-js/modules/es.typed-array.at'
import 'core-js/modules/es.object.has-own'
import 'core-js/modules/es.array.find-last'
import 'core-js/modules/es.array.find-last-index'
import 'core-js/modules/es.string.replace-all'
import 'core-js/modules/es.promise.any'
import 'core-js/modules/es.aggregate-error'
import 'core-js/modules/es.array.to-sorted'
import 'core-js/modules/es.array.to-reversed'
import 'core-js/modules/es.array.to-spliced'
import 'core-js/modules/es.array.with'
import 'core-js/modules/es.object.group-by'
import 'core-js/modules/es.promise.with-resolvers'
import 'core-js/modules/web.structured-clone'
import 'core-js/modules/web.queue-microtask'

type Granularity = 'grapheme' | 'word' | 'sentence'
interface SegmentData { segment: string; index: number; input: string; isWordLike?: boolean }

if (typeof Intl !== 'undefined' && typeof (Intl as unknown as { Segmenter?: unknown }).Segmenter !== 'function') {
  // 字素：区域指示符成对、基字符 + 组合符/变体选择符/ZWJ 序列（覆盖 emoji 家庭、肤色、国旗）
  const GRAPHEME = /\p{Regional_Indicator}{2}|\r\n|(?:\P{M})(?:\p{M}|[\u{1F3FB}-\u{1F3FF}\uFE0E\uFE0F]|\u200D(?:\P{M})(?:\p{M}|[\u{1F3FB}-\u{1F3FF}\uFE0E\uFE0F])*)*|\p{M}+/gsu
  // 词：中日韩表意文字逐字成词；字母数字串成词；空白与标点各自成段
  const WORD = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}_'’]+(?:[.\-][\p{L}\p{N}_]+)*|\s+|[^\s\p{L}\p{N}]/gsu
  const SENTENCE = /[^.!?。！？\n]*(?:[.!?。！？]+|\n|$)\s*/gsu
  class SegmenterPolyfill {
    private readonly granularity: Granularity
    constructor(_locales?: string | string[], options?: { granularity?: Granularity }) {
      this.granularity = options?.granularity ?? 'grapheme'
    }
    resolvedOptions(): { locale: string; granularity: Granularity } { return { locale: 'und', granularity: this.granularity } }
    segment(input: string): Iterable<SegmentData> & { containing(i?: number): SegmentData | undefined } {
      const str = String(input)
      const g = this.granularity
      const re = g === 'word' ? WORD : g === 'sentence' ? SENTENCE : GRAPHEME
      const list = (): SegmentData[] => {
        const out: SegmentData[] = []
        let last = 0
        for (const m of str.matchAll(new RegExp(re.source, re.flags))) {
          if (!m[0]) continue
          const index = m.index ?? 0
          // 正则没覆盖到的孤立代码单元（如孤立代理项）也要输出，保证拼接后与原文一致
          if (index > last) out.push({ segment: str.slice(last, index), index: last, input: str, ...(g === 'word' ? { isWordLike: false } : {}) })
          out.push({ segment: m[0], index, input: str, ...(g === 'word' ? { isWordLike: /[\p{L}\p{N}]/u.test(m[0]) } : {}) })
          last = index + m[0].length
        }
        if (last < str.length) out.push({ segment: str.slice(last), index: last, input: str, ...(g === 'word' ? { isWordLike: false } : {}) })
        return out
      }
      return {
        [Symbol.iterator]: () => list()[Symbol.iterator](),
        containing: (i = 0) => list().find((s) => i >= s.index && i < s.index + s.segment.length),
      }
    }
    static supportedLocalesOf(locales?: string | string[]): string[] { return Array.isArray(locales) ? locales : locales ? [locales] : [] }
  }
  Object.defineProperty(Intl, 'Segmenter', { value: SegmenterPolyfill, configurable: true, writable: true })
}
