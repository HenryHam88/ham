/**
 * 输入栏 📎 底部弹层的「相册 / 拍照」（仅安卓本地版）：
 *   android:pick-media { kind: 'gallery' | 'camera' | 'recover' } → FileDialogResult（与 openFileDialog 同形）
 *   android:save-to-gallery { localPath | absolutePath, mimeType, name } → { album }
 * 选择 / 拍照 / EXIF 校正 / 缩放由 Kotlin 宿主完成（host/MediaHandlers.kt），这里只负责读入为附件。
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipcMain } from 'electron'
import { MAX_ATTACHMENT_SIZE } from '@proma/shared'
import type { FileDialogResult } from '@proma/shared'
import { host, isAndroid } from './host-client'
import { setDocActionHandler } from '../../../electron/src/main/lib/doc-actions'
import { readAttachmentAsBase64 } from '../../../electron/src/main/lib/attachment-service'
import { setResearchPdfRenderer } from '../../../electron/src/main/lib/research/export'

interface HostMediaFile { path: string; filename: string; mediaType: string; size: number }

export function toDialogResult(files: HostMediaFile[]): FileDialogResult {
  const result: Required<FileDialogResult> = { files: [], largeFiles: [], skippedFiles: [] }
  for (const f of files) {
    try {
      const size = statSync(f.path).size
      if (size > MAX_ATTACHMENT_SIZE) {
        result.largeFiles.push({ filename: f.filename, mediaType: f.mediaType, size, path: f.path })
        continue
      }
      result.files.push({ filename: f.filename, mediaType: f.mediaType || 'application/octet-stream', size, data: readFileSync(f.path).toString('base64') })
    } catch (e) {
      result.skippedFiles.push({ filename: f.filename, path: f.path, reason: 'unreadable', message: e instanceof Error ? e.message : String(e) })
    }
  }
  return result
}

export function registerAndroidMediaIpc(): void {
  if (!isAndroid) return
  // 科研文稿导出 PDF：Kotlin 宿主用离屏 WebView 排版打印（PdfExportHandlers.kt）
  setResearchPdfRenderer(async (html, outPath) => {
    const htmlPath = outPath.replace(/\.pdf$/, '') + '.src.html'
    writeFileSync(htmlPath, html)
    try {
      const r = await host.call<{ path: string; pages: number }>('pdf.fromHtml', { htmlPath, outPath }, 3 * 60_000)
      if (!r?.path || !statSync(outPath).size) throw new Error('PDF 生成失败')
    } finally { rmSync(htmlPath, { force: true }) }
  })
  // 预览页「用其它应用打开 / 分享 / 保存到手机」→ Kotlin 宿主（FileProvider ACTION_VIEW / ACTION_SEND、MediaStore Downloads）
  setDocActionHandler(async (action, path) => {
    try {
      if (action === 'open') {
        const err = await host.call<string>('shell.openPath', { path }, 30_000)
        return err ? { ok: false, message: err } : { ok: true }
      }
      if (action === 'share') {
        await host.call('shell.share', { path, title: '分享文件' }, 30_000)
        return { ok: true }
      }
      const r = await host.call<{ name: string; location: string }>('file.saveToDownloads', { path }, 10 * 60_000)
      return { ok: true, message: `已保存到手机「${r.location}」：${r.name}` }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) }
    }
  })
  ipcMain.handle('android:pick-media', async (_e, opts?: { kind?: string }) => {
    const kind = opts?.kind
    const method = kind === 'camera' ? 'media.takePhoto' : kind === 'recover' ? 'media.recoverPhoto' : 'media.pickVisual'
    const r = await host.call<{ canceled?: boolean; files?: HostMediaFile[]; recovered?: boolean }>(method, {}, 30 * 60_000)
    return { ...toDialogResult(r.files ?? []), recovered: !!r.recovered }
  })
  // localPath：附件相对路径（或 ~/.proma 内绝对路径），沿用 readAttachmentAsBase64 的路径安全校验
  ipcMain.handle('android:save-to-gallery', async (_e, opts: { localPath?: string; dataBase64?: string; mimeType?: string; name?: string }) => {
    // dataBase64：渲染层已取回的图片字节（工作区里不在 ~/.proma 下的图片）；否则按附件路径读取
    const raw = opts.dataBase64 ?? (opts.localPath ? readAttachmentAsBase64(opts.localPath) : '')
    if (!raw) throw new Error('没有可保存的图片数据')
    const data = Buffer.from(raw, 'base64')
    if (data.length > 50 * 1024 * 1024) throw new Error('图片过大，无法保存到相册')
    const dir = join(tmpdir(), 'proma-gallery')
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, `${Date.now()}-${(opts.name || 'image').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_')}`)
    writeFileSync(tmp, data)
    try {
      return await host.call<{ album: string; name: string }>('media.saveToGallery', { path: tmp, mimeType: opts.mimeType, name: opts.name }, 60_000)
    } finally {
      // 宿主已把内容复制进 MediaStore，临时文件不再需要
      rmSync(tmp, { force: true })
    }
  })
}
