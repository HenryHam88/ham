import * as React from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import type { TerminalOutputEvent } from '@proma/shared'
import '@xterm/xterm/css/xterm.css'
import { detectIsTouchPrimary, detectIsWindows } from '@/lib/platform'
import { getWindowsPtyOptions } from '@/lib/terminal-windows-pty'

// 保持系统等宽字体的字形度量；仅在 Powerline 私有区字符缺字时回退到 Nerd Font。
const TERMINAL_FONT_FALLBACKS = [
  'ui-monospace',
  'SFMono-Regular',
  'Menlo',
  'Monaco',
  'Consolas',
  '"MesloLGS NF"',
  '"JetBrainsMono Nerd Font"',
  '"JetBrains Mono Nerd Font"',
  '"FiraCode Nerd Font"',
  '"Fira Code Nerd Font"',
  'monospace',
].join(', ')

export interface TerminalTabContentProps {
  terminalId: string
  sessionId: string
  cwd?: string
  /** 右侧工作区切换 Agent 时由所属 Tab 的关闭动作统一终止 PTY。 */
  terminateOnUnmount?: boolean
}

/**
 * 每个 Terminal Tab 保有自己的 xterm 实例和滚动缓冲。父层仅切换 CSS visibility，
 * 因此切 Tab 不会销毁 PTY 或终端屏幕。
 */
export function TerminalTabContent({ terminalId, sessionId, cwd, terminateOnUnmount = true }: TerminalTabContentProps): React.ReactElement {
  const hostRef = React.useRef<HTMLDivElement>(null)
  const terminalRef = React.useRef<Terminal>()
  // 触屏快捷键栏：Ctrl / Alt 为一次性修饰键（按一下作用于下一个输入）
  const showKeyBar = React.useMemo(() => detectIsTouchPrimary(), [])
  const modsRef = React.useRef<TouchMods>({ ctrl: false, alt: false })
  const [mods, setMods] = React.useState<TouchMods>(modsRef.current)
  const sendKey = React.useCallback((seq: string) => {
    const data = applyTouchModifiers(seq, modsRef.current)
    modsRef.current = { ctrl: false, alt: false }; setMods(modsRef.current)
    void window.electronAPI.writeTerminal({ terminalId, data }).catch(console.error)
    terminalRef.current?.focus()
  }, [terminalId])
  const toggleMod = React.useCallback((k: keyof TouchMods) => {
    modsRef.current = { ...modsRef.current, [k]: !modsRef.current[k] }; setMods(modsRef.current)
    terminalRef.current?.focus()
  }, [])
  const fitAddonRef = React.useRef<FitAddon>()
  const lastPtyDimensionsRef = React.useRef<{ cols: number; rows: number }>()
  // StrictMode 会模拟一次卸载再挂载；用单调 generation 区分真实关闭与这次重挂载。
  const lifecycleGenerationRef = React.useRef(0)

  React.useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const lifecycleGeneration = ++lifecycleGenerationRef.current
    const terminal = new Terminal({
      cursorBlink: true,
      convertEol: true,
      // ConPTY 已经负责终端行布局；固定保守 build 让 xterm.js 使用 Windows 的
      // 兼容路径，避免 resize 或输入回车时与 ConPTY 重复重排而导致光标上跳。
      reflowCursorLine: false,
      fontFamily: TERMINAL_FONT_FALLBACKS,
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 5_000,
      windowsPty: detectIsWindows() ? getWindowsPtyOptions() : undefined,
      theme: {
        background: '#111113',
        foreground: '#e6e6e9',
        cursor: '#e6e6e9',
        selectionBackground: '#3f3f46',
      },
    })
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.open(host)
    terminalRef.current = terminal
    fitAddonRef.current = fitAddon
    let ptyCreated = false
    const fit = (): void => {
      try {
        // 不可见的 Tab 会得到 0×0；禁止把 PTY 缩成 FitAddon 的最小 2×1，
        // 否则 Windows ConPTY 会重排屏幕并让交互光标跳动。
        if (host.clientWidth <= 0 || host.clientHeight <= 0 || host.offsetParent === null) return

        fitAddon.fit()
        const { cols, rows } = terminal
        const previous = lastPtyDimensionsRef.current
        if (ptyCreated && cols > 0 && rows > 0 && (previous?.cols !== cols || previous.rows !== rows)) {
          lastPtyDimensionsRef.current = { cols, rows }
          void window.electronAPI.resizeTerminal({ terminalId, cols, rows }).catch(console.error)
        }
      } catch {
        // 终端字体尚未完成测量时忽略；下一次布局变化会再次尝试。
      }
    }
    const resizeObserver = new ResizeObserver(fit)
    resizeObserver.observe(host)
    // 同步完成首帧测量，创建 PTY 时直接使用真实行列，避免 Windows 首次 80×24 → 实际尺寸的重排。
    fit()
    requestAnimationFrame(fit)

    let disposed = false
    let restoring = true
    let lastRenderedSequence = 0
    const pendingOutput: TerminalOutputEvent[] = []
    const acknowledge = (sequence: number): void => {
      if (sequence > 0) window.electronAPI.acknowledgeTerminalOutput({ terminalId, sequence })
    }
    const renderOutput = (event: TerminalOutputEvent): void => {
      if (event.sequence <= lastRenderedSequence) {
        acknowledge(event.sequence)
        return
      }
      terminal.write(event.data, () => {
        if (disposed) return
        lastRenderedSequence = event.sequence
        acknowledge(event.sequence)
      })
    }
    const flushPendingOutput = (): void => {
      pendingOutput.sort((left, right) => left.sequence - right.sequence)
      for (const event of pendingOutput.splice(0)) renderOutput(event)
    }

    const disposeInput = terminal.onData((data) => {
      data = applyTouchModifiers(data, modsRef.current)
      if (modsRef.current.ctrl || modsRef.current.alt) { modsRef.current = { ctrl: false, alt: false }; setMods(modsRef.current) }
      void window.electronAPI.writeTerminal({ terminalId, data }).catch(console.error)
    })
    const disposeOutput = window.electronAPI.onTerminalOutput((event) => {
      if (event.terminalId !== terminalId) return
      if (restoring) pendingOutput.push(event)
      else renderOutput(event)
    })
    const disposeExit = window.electronAPI.onTerminalExit((event) => {
      if (event.terminalId === terminalId) terminal.write(`\r\n\x1b[90m终端已退出（${event.exitCode}）\x1b[0m\r\n`)
    })

    let creation: Promise<unknown> | undefined
    const create = async (): Promise<void> => {
      try {
        const initialCols = Math.max(terminal.cols, 1)
        const initialRows = Math.max(terminal.rows, 1)
        lastPtyDimensionsRef.current = { cols: initialCols, rows: initialRows }
        creation = window.electronAPI.createTerminal({
          terminalId,
          sessionId,
          cwd,
          cols: initialCols,
          rows: initialRows,
        })
        await creation
        if (disposed) return
        ptyCreated = true
        fit()
        const snapshot = await window.electronAPI.getTerminalSnapshot(terminalId)
        terminal.write(snapshot.output, () => {
          if (disposed) return
          lastRenderedSequence = snapshot.sequence
          acknowledge(snapshot.sequence)
          restoring = false
          flushPendingOutput()
          terminal.focus()
        })
      } catch (error) {
        if (disposed) return
        restoring = false
        terminal.write(`\r\n\x1b[31m无法启动终端：${error instanceof Error ? error.message : String(error)}\x1b[0m\r\n`)
      }
    }
    void create()

    return () => {
      disposed = true
      resizeObserver.disconnect()
      disposeInput.dispose()
      disposeOutput()
      disposeExit()
      terminal.dispose()
      terminalRef.current = undefined
      fitAddonRef.current = undefined
      if (terminateOnUnmount) {
        const killIfStillUnmounted = (): void => {
          if (lifecycleGenerationRef.current === lifecycleGeneration) {
            void window.electronAPI.killTerminal(terminalId).catch(console.error)
          }
        }
        // If creation is still pending, wait until it settles so the main process can
        // cancel the newly created PTY instead of leaking it during a real unmount.
        if (creation) void creation.then(killIfStillUnmounted, killIfStillUnmounted)
        else killIfStillUnmounted()
      }
    }
  }, [cwd, sessionId, terminalId, terminateOnUnmount])

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#111113] p-2">
      <div ref={hostRef} className="min-h-0 w-full min-w-0 flex-1" />
      {showKeyBar && <TerminalKeyBar mods={mods} onKey={sendKey} onToggle={toggleMod} />}
    </div>
  )
}


interface TouchMods { ctrl: boolean; alt: boolean }

/** 把一次性 Ctrl / Alt 修饰应用到输入：Ctrl+字母 → 控制字符；Alt → ESC 前缀 */
export function applyTouchModifiers(data: string, mods: TouchMods): string {
  let out = data
  if (mods.ctrl && out.length === 1) {
    const c = out.toUpperCase().charCodeAt(0)
    if (c >= 64 && c <= 95) out = String.fromCharCode(c - 64) // @A-Z[\]^_
    else if (out === ' ') out = '\x00'
    else if (out === '?') out = '\x7f'
  }
  if (mods.alt) out = `\x1b${out}`
  return out
}

const KEY_ROWS: Array<Array<{ label: string; seq?: string; mod?: keyof TouchMods; aria?: string }>> = [
  [
    { label: 'Esc', seq: '\x1b' }, { label: 'Tab', seq: '\t' }, { label: 'Ctrl', mod: 'ctrl' }, { label: 'Alt', mod: 'alt' },
    { label: '↑', seq: '\x1b[A', aria: '上' }, { label: '↓', seq: '\x1b[B', aria: '下' }, { label: '←', seq: '\x1b[D', aria: '左' }, { label: '→', seq: '\x1b[C', aria: '右' },
  ],
  [
    { label: '|', seq: '|' }, { label: '~', seq: '~' }, { label: '/', seq: '/' }, { label: '-', seq: '-' }, { label: '_', seq: '_' },
    { label: '$', seq: '$' }, { label: '*', seq: '*' }, { label: '&', seq: '&' }, { label: 'Home', seq: '\x1b[H' }, { label: 'End', seq: '\x1b[F' },
    { label: 'PgUp', seq: '\x1b[5~' }, { label: 'PgDn', seq: '\x1b[6~' }, { label: '^C', seq: '\x03', aria: '中断 Ctrl+C' },
  ],
]

function TerminalKeyBar({ mods, onKey, onToggle }: { mods: TouchMods; onKey: (seq: string) => void; onToggle: (k: keyof TouchMods) => void }): React.ReactElement {
  return (
    <div className="mt-1 flex shrink-0 select-none flex-col gap-1" role="toolbar" aria-label="终端快捷键">
      {KEY_ROWS.map((row, i) => (
        <div key={i} className="flex gap-1 overflow-x-auto">
          {row.map((k) => {
            const active = k.mod ? mods[k.mod] : false
            return (
              <button
                key={k.label}
                type="button"
                aria-label={k.aria ?? k.label}
                aria-pressed={k.mod ? active : undefined}
                // 阻止按钮抢焦点，避免软键盘收起
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => (k.mod ? onToggle(k.mod) : onKey(k.seq ?? ''))}
                className={`h-9 min-w-[2.5rem] flex-1 rounded-md px-2 font-mono text-[13px] ${active ? 'bg-emerald-600 text-white' : 'bg-white/10 text-zinc-200 active:bg-white/25'}`}
              >
                {k.label}
              </button>
            )
          })}
        </div>
      ))}
    </div>
  )
}
