import { describe, expect, test } from 'bun:test'
import { classifyPdfError, clampZoom, isPdfTooLarge, outputScaleFor, pageAtOffset, parsePageInput, PdfFetchError, PDF_MAX_BYTES, pdfTooLargeMessage } from './pdf-errors'

describe('PDF error classification — "too large" only when it really is', () => {
  test('password / wrong password', () => {
    expect(classifyPdfError({ name: 'PasswordException', code: 1 })).toEqual({ kind: 'password', incorrect: false })
    expect(classifyPdfError({ name: 'PasswordException', code: 2 })).toEqual({ kind: 'password', incorrect: true })
  })
  test('corrupt, missing, http failures, memory', () => {
    expect((classifyPdfError({ name: 'InvalidPDFException' }) as { message: string }).message).toContain('不是有效的 PDF')
    expect((classifyPdfError(new PdfFetchError('x', 404)) as { message: string }).message).toContain('找不到')
    expect((classifyPdfError(new PdfFetchError('x', 403)) as { message: string }).message).toContain('没有权限')
    expect((classifyPdfError(new RangeError('Array buffer allocation failed')) as { message: string }).message).toContain('内存不足')
    expect((classifyPdfError(new TypeError('Failed to fetch')) as { message: string }).message).toContain('本机服务')
  })
  test('no failure mode other than the size limit mentions "过大/太大/超过"', () => {
    for (const e of [{ name: 'InvalidPDFException' }, { name: 'MissingPDFException' }, new PdfFetchError('boom', 500), new Error('weird'), { name: 'UnexpectedResponseException', status: 502 }]) {
      const m = (classifyPdfError(e) as { message: string }).message
      expect(m).not.toMatch(/过大|太大|超过/)
    }
  })
  test('size limit is explicit and shows the real size', () => {
    expect(isPdfTooLarge(PDF_MAX_BYTES + 1)).toBe(true)
    expect(isPdfTooLarge(PDF_MAX_BYTES)).toBe(false)
    expect(isPdfTooLarge(null)).toBe(false)
    expect(pdfTooLargeMessage(200 * 1024 * 1024)).toContain('200 MB')
  })
})

describe('PDF viewer helpers', () => {
  test('page jump input is clamped; garbage rejected', () => {
    expect(parsePageInput('3', 8)).toBe(3)
    expect(parsePageInput(' 99 ', 8)).toBe(8)
    expect(parsePageInput('0', 8)).toBe(1)
    expect(parsePageInput('abc', 8)).toBeNull()
    expect(parsePageInput('2', 0)).toBeNull()
  })
  test('current page follows the viewport centre', () => {
    const pages: Array<[number, number]> = [[0, 800], [812, 800], [1624, 800]]
    expect(pageAtOffset(pages, 10)).toBe(1)
    expect(pageAtOffset(pages, 806)).toBe(1) // gap
    expect(pageAtOffset(pages, 900)).toBe(2)
    expect(pageAtOffset(pages, 5000)).toBe(3)
  })
  test('zoom clamp and canvas budget', () => {
    expect(clampZoom(10)).toBe(4); expect(clampZoom(0.1)).toBe(0.5); expect(clampZoom(1.5)).toBe(1.5)
    expect(outputScaleFor(360, 500, 3)).toBe(3)
    expect(outputScaleFor(1440, 2000, 3)).toBeLessThan(3) // 4x zoom page would exceed the pixel budget at dpr 3
  })
})
