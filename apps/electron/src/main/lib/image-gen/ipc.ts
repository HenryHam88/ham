/** 生图模型设置 IPC（image-gen:*；安卓界面经 window.__promaTransport 调用） */
import { ipcMain } from 'electron'
import { IMAGE_PROVIDER_PRESETS } from './providers'
import {
  deleteImageChannel, fetchImageModelsForDraft, getImageSettings, listReusableChatChannels, saveImageChannel,
  setDefaultImageModel, testImageModel, type ImageChannelInput, type ImageConnectionDraft,
} from './service'
import type { ImageProviderId } from './config-core'

export function registerImageGenIpc(): void {
  ipcMain.handle('image-gen:presets', () => IMAGE_PROVIDER_PRESETS)
  ipcMain.handle('image-gen:list', () => getImageSettings())
  ipcMain.handle('image-gen:chat-channels', (_e, provider?: ImageProviderId) => listReusableChatChannels(provider))
  ipcMain.handle('image-gen:save', (_e, input: ImageChannelInput) => saveImageChannel(input))
  ipcMain.handle('image-gen:delete', (_e, id: string) => deleteImageChannel(id))
  ipcMain.handle('image-gen:set-default', (_e, channelId: string, modelId: string) => setDefaultImageModel(channelId, modelId))
  ipcMain.handle('image-gen:fetch-models', (_e, draft: ImageConnectionDraft) => fetchImageModelsForDraft(draft))
  ipcMain.handle('image-gen:test', (_e, draft: ImageConnectionDraft & { modelId: string }) => testImageModel(draft))
}
