/**
 * 系统闹钟唤醒：把「下一次定时任务 / 提醒」的时间交给宿主 AlarmManager（setExactAndAllowWhileIdle，
 * 无精确闹钟权限时退化为 setAndAllowWhileIdle）。
 *
 * 上游 automation-scheduler / planning-reminder-scheduler 都是 30 秒轮询，进程活着就能触发；
 * 但 Doze / 进程被回收时轮询停止。闹钟到点后宿主 AlarmReceiver 会拉起 CoreService（必要时重启内核），
 * 内核恢复后上游轮询在 30 秒内处理到期项（启动恢复逻辑也会处理已过期项）。
 */
import { host, isAndroid } from './host-client'
import { listAutomations } from '../../../electron/src/main/lib/automation-manager'
import { getNextPlanningReminderAt } from '../../../electron/src/main/lib/planning-manager'

const ALARM_ID = 'proma-next-wake'
/** 闹钟提前量：让内核有时间启动并在轮询周期内命中 */
const LEAD_MS = 45_000
let lastScheduled: number | null | undefined

export function computeNextWakeAt(now = Date.now()): number | null {
  let next: number | null = null
  try {
    for (const a of listAutomations()) {
      const at = (a as { active?: boolean; nextRunAt?: number }).active ? (a as { nextRunAt?: number }).nextRunAt : undefined
      if (typeof at === 'number' && at > now && (next === null || at < next)) next = at
    }
  } catch (e) { console.warn('[唤醒] 读取定时任务失败:', e) }
  try {
    const r = getNextPlanningReminderAt(now)
    if (r !== null && (next === null || r < next)) next = r
  } catch (e) { console.warn('[唤醒] 读取提醒失败:', e) }
  return next
}

export async function syncWakeAlarm(): Promise<void> {
  const next = computeNextWakeAt()
  const at = next === null ? null : Math.max(Date.now() + 5_000, next - LEAD_MS)
  if (at === lastScheduled) return
  if (at === null) await host.call('alarm.cancel', { id: ALARM_ID }, 10_000)
  else await host.call('alarm.schedule', { id: ALARM_ID, at, kind: 'wake' }, 10_000)
  lastScheduled = at
}

export function startWakeScheduler(): void {
  if (!isAndroid) return
  const run = (): void => { void syncWakeAlarm().catch((e) => console.warn('[唤醒] 设置闹钟失败:', e?.message ?? e)) }
  setTimeout(run, 3_000).unref()
  setInterval(run, 60_000).unref()
  host.on('event:alarm.fired', () => { lastScheduled = undefined; setTimeout(run, 2_000).unref() })
  host.on('connected', () => { lastScheduled = undefined; run() })
}
