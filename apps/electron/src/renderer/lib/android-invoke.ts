/** 调用安卓本地版内核专属 IPC（android:* 通道，apps/server/src/android/*） */
export function androidInvoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const t = (window as unknown as { __promaTransport?: { invoke(c: string, a: unknown[]): Promise<unknown> } }).__promaTransport
  if (!t) return Promise.reject(new Error('未连接 Proma 内核'))
  return t.invoke(channel, args) as Promise<T>
}

/** 去掉 IPC 错误前缀（Error invoking remote method 'x': Error: ...），只留给用户看的那句 */
export function cleanIpcError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^(Error|IllegalStateException):\s*/, '').trim() || '操作失败'
}
