/**
 * 非安卓环境的 HTML → PDF：
 *  - 桌面 Electron：隐藏 BrowserWindow + webContents.printToPDF
 *  - 宿主测试 / 无界面服务器：设置 PROMA_RESEARCH_PDF_CHROME=<chrome 路径> 时用无头 Chrome --print-to-pdf
 * 安卓由 apps/server/src/android/android-media.ts 注入 Kotlin 宿主实现，优先级最高。
 */
import { execFile } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setResearchPdfRenderer, type PdfRenderer } from './export'

function chromeRenderer(bin: string): PdfRenderer {
  return (html, outPath) => new Promise((resolve, reject) => {
    const src = outPath.replace(/\.pdf$/, '') + '.src.html'
    writeFileSync(src, html)
    execFile(bin, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-pdf-header-footer', `--print-to-pdf=${outPath}`, pathToFileURL(src).href], { timeout: 120_000 }, (err) => {
      rmSync(src, { force: true })
      if (err) reject(new Error(`PDF 生成失败：${err.message}`)); else if (!existsSync(outPath)) reject(new Error('PDF 生成失败')); else resolve()
    })
  })
}

async function electronRenderer(): Promise<PdfRenderer | null> {
  try {
    const electron = await import('electron') as unknown as { BrowserWindow?: new (o: object) => { loadURL(u: string): Promise<void>; webContents: { printToPDF(o: object): Promise<Buffer> }; destroy(): void } }
    const BW = electron.BrowserWindow
    if (!BW || process.env.PROMA_ANDROID === '1' || !process.versions.electron) return null
    return async (html, outPath) => {
      const win = new BW({ show: false, webPreferences: { javascript: false, offscreen: true } })
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
        const buf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { marginType: 'none' } })
        writeFileSync(outPath, buf)
      } finally { win.destroy() }
    }
  } catch { return null }
}

/** 在 registerResearchIpc 里调用；安卓注入的实现之后会覆盖这里 */
export async function installDefaultPdfRenderer(): Promise<void> {
  if (process.env.PROMA_ANDROID === '1') return
  const chrome = process.env.PROMA_RESEARCH_PDF_CHROME
  if (chrome && existsSync(chrome)) { setResearchPdfRenderer(chromeRenderer(chrome)); return }
  const r = await electronRenderer()
  if (r) setResearchPdfRenderer(r)
}
