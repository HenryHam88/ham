/**
 * 替代 apps/electron/src/main/index.ts 的导出（个别 lib 模块从 '../index' 引用 getMainWindow）。
 * 直接引用原 index.ts 会触发 Electron 窗口启动流程，因此服务器版由 esbuild 插件重定向到这里。
 */
export { getMainWindow } from '../../electron/src/main/lib/main-window-store'
