/**
 * 文档操作（预览页的「用其它应用打开 / 分享 / 保存到手机」）。
 * 安卓宿主在启动时通过 setDocActionHandler 接管；桌面退化为系统打开 / 在文件夹中显示。
 */
import { shell } from 'electron'

export type DocAction = 'open' | 'share' | 'save'
export type DocActionResult = { ok: boolean; message?: string }
export type DocActionHandler = (action: DocAction, absolutePath: string) => Promise<DocActionResult>

let handler: DocActionHandler | null = null
export function setDocActionHandler(h: DocActionHandler | null): void { handler = h }

export async function runDocAction(action: DocAction, absolutePath: string): Promise<DocActionResult> {
  if (handler) return handler(action, absolutePath)
  if (action === 'open') {
    const err = await shell.openPath(absolutePath)
    return err ? { ok: false, message: err } : { ok: true }
  }
  if (action === 'save') { shell.showItemInFolder(absolutePath); return { ok: true } }
  return { ok: false, message: '当前平台不支持分享' }
}
