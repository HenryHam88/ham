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
