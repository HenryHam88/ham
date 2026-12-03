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

export function registerSubagentIpc(): void {
  ipcMain.handle(SUBAGENT_IPC.GET_SETTINGS, () => settingsView())
  ipcMain.handle(SUBAGENT_IPC.SET_SETTINGS, (_e, patch: unknown) => {
    updateSubagentSettings(patch)
    getSubagentManager().onSettingsChanged()
    return settingsView()
  })
  ipcMain.handle(SUBAGENT_IPC.GET_RUN, (_e, runId: string) => getSubagentManager().getRunDetail(String(runId)))
  ipcMain.handle(SUBAGENT_IPC.GET_RUN_BY_TOOL, (_e, toolUseId: string) => getSubagentManager().findRunByToolUseId(String(toolUseId)))
  ipcMain.handle(SUBAGENT_IPC.GET_TASK, (_e, opts: { runId: string; taskId: string }) => getSubagentManager().getTask(String(opts?.runId), String(opts?.taskId)))
  ipcMain.handle(SUBAGENT_IPC.LIST_RUNS, (_e, sessionId?: string) => getSubagentManager().listRuns(sessionId))
  ipcMain.handle(SUBAGENT_IPC.CONFIRM, (_e, opts: { runId: string; accept: boolean }) => getSubagentManager().confirm(String(opts?.runId), !!opts?.accept))
  ipcMain.handle(SUBAGENT_IPC.STOP_RUN, (_e, runId: string) => getSubagentManager().stopRun(String(runId)))
  ipcMain.handle(SUBAGENT_IPC.STOP_TASK, (_e, opts: { runId: string; taskId: string }) => getSubagentManager().stopTask(String(opts?.runId), String(opts?.taskId)))
  ipcMain.handle(SUBAGENT_IPC.RERUN_TASK, (_e, opts: { runId: string; taskId: string }) => getSubagentManager().rerunTask(String(opts?.runId), String(opts?.taskId)))
  ipcMain.handle(SUBAGENT_IPC.RERUN_FAILED, (_e, runId: string) => getSubagentManager().rerunFailed(String(runId)))
  ipcMain.handle(SUBAGENT_IPC.RESUME_RUN, (_e, runId: string) => getSubagentManager().resumeRun(String(runId)))
}
