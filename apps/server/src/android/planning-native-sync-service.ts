/**
 * 安卓版「计划 ↔ 系统日历」同步服务：替换上游 planning-native-sync-service.ts（构建时按路径重定向，导出完全一致）。
 *
 * 上游在 macOS 上通过 EventKit 原生插件执行 7 个命令；这里把同样的命令经 Host RPC `planning.native`
 * 交给 Kotlin（PlanningSyncHandlers.kt，CalendarContract 实现）。语义差异：
 *  - 日历（calendar）：完整支持（授权、目标列表、读取、写入、删除、变更订阅）。
 *  - 提醒事项（reminder）：安卓没有系统级提醒事项存储 → 始终 unsupported；Todo 提醒由 Proma 自己调度并发系统通知。
 * 非安卓（宿主测试）时与上游非 macOS 行为一致：supported=false，不抛错。
 */
import type {
  PlanningNativeSyncEntity,
  PlanningNativeSyncPermission,
  PlanningNativeSyncStatus,
  PlanningNativeSyncTarget,
} from '@proma/shared'
import { host, isAndroid } from './host-client'

type NativePermissionResponse = { entity: PlanningNativeSyncEntity; status: PlanningNativeSyncPermission; granted?: boolean; error?: string }

const unsupported = (entity: PlanningNativeSyncEntity): NativePermissionResponse => ({ entity, status: 'unsupported' })
const supportedEntity = (entity: PlanningNativeSyncEntity): boolean => isAndroid && entity === 'calendar'

async function command<T>(cmd: string, entity: PlanningNativeSyncEntity, payload: object = {}, timeoutMs = 20_000): Promise<T> {
  return host.call<T>('planning.native', { command: cmd, entity, payload }, timeoutMs)
}

async function getPermission(entity: PlanningNativeSyncEntity): Promise<NativePermissionResponse> {
  if (!supportedEntity(entity)) return unsupported(entity)
  try { return await command<NativePermissionResponse>('authorizationStatus', entity) } catch (error) {
    return { entity, status: 'unavailable', error: error instanceof Error ? error.message : String(error) }
  }
}

export async function getPlanningNativeSyncStatus(): Promise<PlanningNativeSyncStatus> {
  if (!isAndroid) return { supported: false, calendar: unsupported('calendar'), reminder: unsupported('reminder') }
  const calendar = await getPermission('calendar')
  return { supported: true, calendar, reminder: unsupported('reminder') }
}

export async function requestPlanningNativeSyncAccess(entity: PlanningNativeSyncEntity): Promise<NativePermissionResponse> {
  if (!supportedEntity(entity)) return unsupported(entity)
  try {
    // 系统权限弹窗需要用户操作；应用在后台时宿主会等待回到前台（最多 2 分钟）
    return await command<NativePermissionResponse>('requestAccess', entity, {}, 150_000)
  } catch (error) {
    return { entity, status: 'unavailable', error: error instanceof Error ? error.message : String(error) }
  }
}

export async function listPlanningNativeSyncTargets(entity: PlanningNativeSyncEntity): Promise<PlanningNativeSyncTarget[]> {
  if (!supportedEntity(entity)) return []
  if ((await getPermission(entity)).status !== 'full-access') return []
  try { return await command<PlanningNativeSyncTarget[]>('listWritableTargets', entity) } catch { return [] }
}

export async function listPlanningNativeConnectionTargets(entity: PlanningNativeSyncEntity): Promise<PlanningNativeSyncTarget[]> {
  if (!supportedEntity(entity)) return []
  if ((await getPermission(entity)).status !== 'full-access') return []
  try { return await command<PlanningNativeSyncTarget[]>('listTargets', entity) } catch { return [] }
}

export interface PlanningNativeSyncItem {
  targetId: string
  identity: string
  calendarItemIdentifier?: string
  allowRecreate?: boolean
  title: string
  notes?: string
  startAt?: number
  endAt?: number
  allDay?: boolean
  dueAt?: number
  dueDateOnly?: boolean
  priority?: 'low' | 'medium' | 'high'
  completed?: boolean
  completedAt?: number
}

export interface PlanningNativeExternalItem {
  calendarItemIdentifier: string
  calendarItemExternalIdentifier?: string
  title: string
  notes?: string
  startAt?: number
  endAt?: number
  allDay?: boolean
  dueAt?: number
  priority?: 'low' | 'medium' | 'high'
  completed?: boolean
  completedAt?: number
  dueDateOnly?: boolean
  isRecurring?: boolean
  lastModifiedAt: number
}

export interface PlanningNativeSyncIdentifiers {
  calendarItemIdentifier?: string
  calendarItemExternalIdentifier?: string
}

function clean<T extends object>(o: T): T {
  // JSON 中的 null 统一转 undefined，保持与 EventKit 插件输出一致
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k] === null) delete o[k]
  return o
}

export async function listPlanningNativeConnectionItems(entity: PlanningNativeSyncEntity, targetId: string, range?: { from: number; to: number }): Promise<PlanningNativeExternalItem[]> {
  if (!supportedEntity(entity)) return []
  if ((await getPermission(entity)).status !== 'full-access') return []
  const items = await command<PlanningNativeExternalItem[]>('listItems', entity, { targetId, ...range }, 60_000)
  return (items ?? []).map(clean)
}

export async function listPlanningNativeConnectionItemsByIdentifier(entity: PlanningNativeSyncEntity, targetId: string, calendarItemIdentifiers: string[]): Promise<PlanningNativeExternalItem[]> {
  if (calendarItemIdentifiers.length === 0 || !supportedEntity(entity)) return []
  if ((await getPermission(entity)).status !== 'full-access') return []
  const items = await command<PlanningNativeExternalItem[]>('listItems', entity, { targetId, calendarItemIdentifiers }, 60_000)
  return (items ?? []).map(clean)
}

export function subscribePlanningNativeSyncChanges(listener: () => void): boolean {
  if (!isAndroid) return false
  host.on('event:planning.native.changed', () => { try { listener() } catch (e) { console.warn('[日历同步] 变更回调失败', e) } })
  host.on('connected', () => { void command('subscribe', 'calendar').catch(() => undefined) })
  void command('subscribe', 'calendar').catch(() => undefined)
  return true
}

export async function upsertPlanningNativeSyncItem(entity: PlanningNativeSyncEntity, item: PlanningNativeSyncItem): Promise<PlanningNativeSyncIdentifiers> {
  if (!isAndroid) throw new Error('当前平台不支持系统日历同步')
  if (entity !== 'calendar') throw new Error('安卓没有系统提醒事项，Todo 仅保存在 Proma 内（到期提醒以系统通知送达）')
  if (typeof item.startAt !== 'number') throw new Error('日程缺少开始时间')
  return clean(await command<PlanningNativeSyncIdentifiers>('upsert', entity, item))
}

export async function removePlanningNativeSyncItem(entity: PlanningNativeSyncEntity, item: Pick<PlanningNativeSyncItem, 'targetId' | 'identity' | 'calendarItemIdentifier' | 'startAt'>): Promise<void> {
  if (!supportedEntity(entity)) return
  await command<Record<string, never>>('remove', entity, item)
}
