/**
 * 子代理 IPC（subagents:* 通道；界面经 window.__promaTransport / electronAPI 调用）
 */
import { ipcMain } from 'electron'
import { SUBAGENT_IPC } from '@proma/shared'
import { getSubagentManager, listSubagentModelCandidates } from './service'
import { readSubagentSettings, updateSubagentSettings } from './settings'

function settingsView(): Record<string, unknown> {
  return { settings: readSubagentSettings(), models: listSubagentModelCandidates() }
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
}

export function registerSubagentIpc(): void {
  ipcMain.handle(SUBAGENT_IPC.GET_SETTINGS, () => settingsView())
  ipcMain.handle(SUBAGENT_IPC.SET_SETTINGS, (_e, patch: unknown) => {
    updateSubagentSettings(patch)
    getSubagentManager().onSettingsChanged()
    return settingsView()
  })
  const m = () => getSubagentManager()
  ipcMain.handle(SUBAGENT_IPC.GET_RUN, (_e, runId: unknown) => m().getRunDetail(String(runId)))
  ipcMain.handle(SUBAGENT_IPC.GET_RUN_BY_TOOL, (_e, toolUseId: unknown) => m().findRunByToolUseId(String(toolUseId)))
  ipcMain.handle(SUBAGENT_IPC.GET_TASK, (_e, opts: unknown) => { const o = obj(opts); return m().getTask(String(o.runId), String(o.taskId)) })
  ipcMain.handle(SUBAGENT_IPC.LIST_RUNS, (_e, sessionId: unknown) => m().listRuns(typeof sessionId === 'string' ? sessionId : undefined))
  ipcMain.handle(SUBAGENT_IPC.CONFIRM, (_e, opts: unknown) => { const o = obj(opts); return m().confirm(String(o.runId), o.accept === true) })
  ipcMain.handle(SUBAGENT_IPC.STOP_RUN, (_e, runId: unknown) => m().stopRun(String(runId)))
  ipcMain.handle(SUBAGENT_IPC.STOP_TASK, (_e, opts: unknown) => { const o = obj(opts); return m().stopTask(String(o.runId), String(o.taskId)) })
  ipcMain.handle(SUBAGENT_IPC.RERUN_TASK, (_e, opts: unknown) => { const o = obj(opts); return m().rerunTask(String(o.runId), String(o.taskId)) })
  ipcMain.handle(SUBAGENT_IPC.RERUN_FAILED, (_e, runId: unknown) => m().rerunFailed(String(runId)))
  ipcMain.handle(SUBAGENT_IPC.RESUME_RUN, (_e, runId: unknown) => m().resumeRun(String(runId)))
}
