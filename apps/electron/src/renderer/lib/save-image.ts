/**
 * 保存图片：安卓本地版保存到系统相册（Pictures/Proma），其它平台沿用「另存为」
 */
import { toast } from 'sonner'
import { detectIsAndroidLocal } from './platform'
import { androidInvoke, cleanIpcError } from './android-invoke'

const IS_ANDROID_LOCAL = detectIsAndroidLocal()

export const SAVE_IMAGE_LABEL = IS_ANDROID_LOCAL ? '保存到相册' : '保存图片'

function guessMime(name: string): string {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic' } as Record<string, string>)[ext] ?? 'image/png'
}

export function saveImage(localPath: string, filename: string, mimeType?: string): void {
  if (!IS_ANDROID_LOCAL) {
    void window.electronAPI.saveImageAs(localPath, filename)
    return
  }
  void (async () => {
    const id = toast.loading('正在保存到相册…')
    try {
      const r = await androidInvoke<{ album: string; name: string }>('android:save-to-gallery', { localPath, mimeType: mimeType ?? guessMime(filename), name: filename })
      toast.success(`已保存到相册（${r?.album ?? 'Pictures/Proma'}）`, { id })
    } catch (error) {
      toast.error(`保存失败：${cleanIpcError(error)}`, { id, action: { label: '重试', onClick: () => saveImage(localPath, filename, mimeType) } })
    }
  })()
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onerror = () => reject(new Error('读取图片失败'))
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.readAsDataURL(blob)
  })
}

/**
 * 保存已解析成 URL 的图片（工作区里的图片文件，不一定在 ~/.proma 下）：
 * 安卓取回字节后交给宿主写入相册；其它平台用「另存为」（按原路径）。
 */
export function saveImageFromUrl(url: string, filename: string, mimeType: string | undefined, fallbackPath?: string): void {
  if (!IS_ANDROID_LOCAL) {
    if (fallbackPath) void window.electronAPI.saveImageAs(fallbackPath, filename)
    return
  }
  void (async () => {
    const id = toast.loading('正在保存到相册…')
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`读取图片失败（${res.status}）`)
      const blob = await res.blob()
      const dataBase64 = await blobToBase64(blob)
      const r = await androidInvoke<{ album: string; name: string }>('android:save-to-gallery', { dataBase64, mimeType: mimeType ?? (blob.type || guessMime(filename)), name: filename })
      toast.success(`已保存到相册（${r?.album ?? 'Pictures/Proma'}）`, { id })
    } catch (error) {
      toast.error(`保存失败：${cleanIpcError(error)}`, { id, action: { label: '重试', onClick: () => saveImageFromUrl(url, filename, mimeType, fallbackPath) } })
    }
  })()
}
