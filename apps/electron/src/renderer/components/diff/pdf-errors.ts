/** PDF 加载 / 渲染错误 → 给用户看的准确说明（只有真的超限才说「太大」） */

export const PDF_MAX_BYTES = 120 * 1024 * 1024

export type PdfFailure =
  | { kind: 'password'; incorrect: boolean }
  | { kind: 'error'; message: string }

const mb = (n: number): string => `${Math.round((n / 1024 / 1024) * 10) / 10} MB`

export function pdfTooLargeMessage(bytes: number): string {
  return `这个 PDF 有 ${mb(bytes)}，超过了内置预览的上限（${mb(PDF_MAX_BYTES)}）。请用「其它应用打开」查看。`
}

export class PdfFetchError extends Error {
  constructor(message: string, readonly status?: number) { super(message); this.name = 'PdfFetchError' }
}

/** pdf.js 抛出的异常按 name / code 归类（它们不是 Error 子类实例，只能看 name） */
export function classifyPdfError(error: unknown): PdfFailure {
  const e = error as { name?: string; code?: number; message?: string; status?: number } | null
  const name = e?.name ?? ''
  if (name === 'PasswordException') return { kind: 'password', incorrect: e?.code === 2 }
  if (name === 'PdfFetchError') {
    if (e?.status === 404) return { kind: 'error', message: '找不到这个文件（可能已被删除或移动）' }
    if (e?.status === 403 || e?.status === 401) return { kind: 'error', message: '没有权限读取这个文件' }
    return { kind: 'error', message: e?.message || '读取文件失败' }
  }
  if (name === 'InvalidPDFException') return { kind: 'error', message: '这个文件不是有效的 PDF，或者已经损坏，无法预览' }
  if (name === 'MissingPDFException') return { kind: 'error', message: '找不到这个 PDF 文件' }
  if (name === 'UnexpectedResponseException') return { kind: 'error', message: `读取文件失败（服务返回了意外的响应${e?.status ? ` ${e.status}` : ''}）` }
  if (name === 'AbortException') return { kind: 'error', message: '已取消加载' }
  if (name === 'TypeError' && /fetch|network|Failed/i.test(e?.message ?? '')) return { kind: 'error', message: '读取文件失败：本机服务没有响应，请稍后重试' }
  if (name === 'RangeError' || /out of memory|allocation/i.test(e?.message ?? '')) return { kind: 'error', message: '手机内存不足，无法在内置预览里打开这个 PDF。请用「其它应用打开」。' }
  return { kind: 'error', message: `无法显示这个 PDF：${e?.message || '未知错误'}` }
}

/** 按 Content-Length 判断是否超限（没有长度信息时返回 false，读完再判断） */
export function isPdfTooLarge(contentLength: number | null | undefined): boolean {
  return typeof contentLength === 'number' && Number.isFinite(contentLength) && contentLength > PDF_MAX_BYTES
}

/** 页码输入 → 合法页码（1..total）；无法解析时返回 null */
export function parsePageInput(raw: string, total: number): number | null {
  const n = Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(n) || total <= 0) return null
  return Math.min(total, Math.max(1, n))
}

/** 当前页：视口垂直中线落在哪一页（pages 为每页的 [top, height]），中线落在页间空隙时取上一页 */
export function pageAtOffset(pages: ReadonlyArray<readonly [number, number]>, centerY: number): number {
  let lo = 0
  let hi = pages.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (pages[mid]![0] <= centerY) { ans = mid; lo = mid + 1 } else hi = mid - 1
  }
  return ans + 1
}

/** 缩放限制与档位 */
export const PDF_MIN_ZOOM = 0.5
export const PDF_MAX_ZOOM = 4
export const clampZoom = (z: number): number => Math.min(PDF_MAX_ZOOM, Math.max(PDF_MIN_ZOOM, z))

/** 输出分辨率：不超过设备像素比，且单页画布不超过 maxPixels（避免大页 / 大缩放时内存暴涨） */
export function outputScaleFor(cssWidth: number, cssHeight: number, dpr: number, maxPixels = 14_000_000): number {
  const byBudget = Math.sqrt(maxPixels / Math.max(1, cssWidth * cssHeight))
  return Math.max(0.5, Math.min(dpr, byBudget, 3))
}
