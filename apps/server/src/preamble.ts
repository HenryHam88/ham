/**
 * 必须最先执行：在任何 Proma 主进程模块加载前设置运行环境。
 */
import './android/native-addon'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// 构建产物目录结构：<root>/server.cjs、<root>/resources/、<root>/web/
const root = __dirname
const resourcesDir = process.env.PROMA_RESOURCES_DIR || join(root, 'resources')
;(process as NodeJS.Process & { resourcesPath: string }).resourcesPath = resourcesDir

const versionFile = join(root, 'version.json')
if (existsSync(versionFile)) {
  try {
    const v = JSON.parse(readFileSync(versionFile, 'utf8')) as { appVersion?: string; serverVersion?: string }
    if (v.appVersion && !process.env.PROMA_APP_VERSION) process.env.PROMA_APP_VERSION = v.appVersion
    if (v.serverVersion) process.env.PROMA_SERVER_VERSION = v.serverVersion
  } catch { /* 忽略 */ }
}
process.env.PROMA_APP_PATH = root
process.env.PROMA_SERVER_MODE = '1'
