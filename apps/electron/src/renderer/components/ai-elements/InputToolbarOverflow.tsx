/**
 * InputToolbarOverflow - 输入框底部工具栏的响应式折叠容器
 *
 * 当容器宽度不足以容纳所有工具按钮时，按尾部优先顺序把多余按钮
 * 折叠进右上角的「更多」Popover，避免按钮被挤压堆叠。
 *
 * 关键设计：
 * - 每个 item 在任意时刻只挂载一次（要么在主行，要么在 Popover 内），
 *   避免有 IPC 订阅 / useEffect 副作用的按钮被双重挂载。
 * - 首帧直接渲染全部 items 用于测量宽度，下一帧根据容器宽度计算可见数。
 *   宽度不足时，跨边界的按钮会从主行迁移到 Popover（unmount → remount，
 *   开销可接受，且仅在用户调整窗口尺寸的边界点发生）。
 * - ResizeObserver 同时监听容器宽度和主行内每个 item 的宽度变化
 *   （例如 ModelSelector 切换模型后宽度会变）。
 * - 「更多」里的按钮被点击时先收起「更多」，再由按钮打开自己的弹层 / 对话框（附件、联网、思考、
 *   系统提示词、轮次、权限模式……），保证新弹层不会被「更多」盖住。为了不让按钮（及其挂在按钮里的
 *   弹层状态）随菜单关闭被卸载，菜单内容常驻挂载，关闭时只隐藏、不可点击、不可聚焦。
 */

import * as React from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { inputToolbarButtonClass } from './input-toolbar-styles'

export interface ToolbarItem {
  /** 唯一标识 */
  key: string
  /** 行内渲染的节点（建议是 36px 圆角矩形按钮或带文本的紧凑按钮） */
  node: React.ReactNode
  /** 为 true 时尽量留在主行，不被折进「更多」（例如手机上的记忆上下文、权限模式） */
  pinned?: boolean
}

interface InputToolbarOverflowProps {
  /** 左侧按钮列表，按从左到右顺序，靠右的优先进溢出菜单 */
  items: ToolbarItem[]
  /** 右侧固定区（如发送 / 停止按钮），不参与折叠 */
  trailing?: React.ReactNode
  /** 按钮间距（px），与外部 gap-1.5 (0.375rem) 对应 */
  gapPx?: number
  /** 「更多」按钮宽度（px） */
  moreButtonPx?: number
  /** 容器额外 className */
  className?: string
}

const DEFAULT_GAP_PX = 6
const DEFAULT_MORE_BUTTON_PX = 36

export function InputToolbarOverflow({
  items,
  trailing,
  gapPx = DEFAULT_GAP_PX,
  moreButtonPx = DEFAULT_MORE_BUTTON_PX,
  className,
}: InputToolbarOverflowProps): React.ReactElement {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const itemRefs = React.useRef<Map<string, HTMLDivElement>>(new Map())
  const [containerWidth, setContainerWidth] = React.useState(0)
  const [itemWidths, setItemWidths] = React.useState<Record<string, number>>({})
  const [popoverOpen, setPopoverOpen] = React.useState(false)

  // 溢出菜单里的按钮打开自己的底部弹层（附件 / 联网提示）时先收起菜单，避免菜单盖住弹层
  React.useEffect(() => {
    const close = (): void => setPopoverOpen(false)
    window.addEventListener('pm-toolbar-overflow-close', close)
    return () => window.removeEventListener('pm-toolbar-overflow-close', close)
  }, [])

  // 容器宽度监听
  React.useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return
    setContainerWidth(el.getBoundingClientRect().width)

    let raf = 0
    const observer = new ResizeObserver((entries) => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const entry = entries[0]
        if (entry) setContainerWidth(entry.contentRect.width)
      })
    })
    observer.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])

  // 监听主行内每个 item 的实际宽度（覆盖 ModelSelector 等动态宽度场景）
  // 注意：依赖列表为空——每次 render 后由下方的 ref 注册 + 这里读取实现自动测量
  const readWidths = React.useCallback((): void => {
    setItemWidths((prev) => {
      const next: Record<string, number> = { ...prev }
      let changed = false
      for (const [key, el] of itemRefs.current.entries()) {
        const w = el.getBoundingClientRect().width
        // 宽度为 0 的项（如暂无数据的上下文用量徽标）也记为已测量，否则「全部测到才计算」永远不成立、溢出失效
        if (w < 0 || !el.isConnected) continue
        if (next[key] === undefined || Math.abs(next[key]! - w) > 0.5) {
          next[key] = w
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [])

  // 仅在 items 列表（key 集合）变化时重新注册 observer；
  // 宽度变化由 ResizeObserver 推送给 readWidths，不需要每次 render 都重订阅。
  // 之前缺依赖数组导致每次 render 都重跑 → setItemWidths → re-render → 死循环（React #185）。
  const itemKeysSignature = items.map((it) => it.key).join('|')
  React.useLayoutEffect(() => {
    readWidths()
    let raf = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(readWidths)
    })
    for (const el of itemRefs.current.values()) {
      observer.observe(el)
    }
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [itemKeysSignature, readWidths])

  /**
   * 计算可见数量：依次累加 item 宽度直到超出容器，
   * 再为「更多」按钮预留空间倒推出最终能放下的 item 数。
   * 缺失测量数据时返回 items.length，让所有 item 先显示再测量。
   */
  const visibleFluidKeys = React.useMemo(() => {
    const fluid = items.filter((it) => !it.pinned)
    const pinned = items.filter((it) => it.pinned)
    if (containerWidth === 0) return new Set(items.map((it) => it.key))
    if (!items.every((it) => itemWidths[it.key] !== undefined)) return new Set(items.map((it) => it.key))

    const widthOf = (list: ToolbarItem[], startGap: boolean): number => {
      let t = 0
      list.forEach((it, i) => { t += itemWidths[it.key]! + ((startGap || i > 0) ? gapPx : 0) })
      return t
    }
    const pinnedW = widthOf(pinned, false)
    const maybeMore = (hidden: number): number => hidden > 0 ? moreButtonPx + gapPx : 0
    let fit = fluid.length
    while (fit >= 0) {
      const shown = fluid.slice(0, fit)
      const hidden = fluid.length - fit
      const total = widthOf(shown, false) + (shown.length && pinned.length ? gapPx : 0) + pinnedW + maybeMore(hidden)
      if (total <= containerWidth || fit === 0) break
      fit -= 1
    }
    return new Set([...fluid.slice(0, Math.max(0, fit)).map((it) => it.key), ...pinned.map((it) => it.key)])
  }, [containerWidth, itemWidths, items, gapPx, moreButtonPx])

  const visibleItems = items.filter((it) => visibleFluidKeys.has(it.key))
  const overflowItems = items.filter((it) => !visibleFluidKeys.has(it.key))
  const hasOverflow = overflowItems.length > 0

  const setItemRef = (key: string) => (el: HTMLDivElement | null): void => {
    if (el) itemRefs.current.set(key, el)
    else itemRefs.current.delete(key)
  }

  return (
    <div
      className={cn(
        'flex items-center justify-between px-2 py-1 h-[48px] gap-4',
        className
      )}
    >
      <div
        ref={containerRef}
        className="flex items-center gap-1.5 flex-1 min-w-0 overflow-hidden"
      >
        {visibleItems.map((it) => (
          <div key={it.key} ref={setItemRef(it.key)} className="shrink-0 flex items-center">
            {it.node}
          </div>
        ))}
        {hasOverflow && (
          <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className={inputToolbarButtonClass}
                    aria-label="更多工具"
                  >
                    <MoreHorizontal className="size-5" />
                  </Button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="top">
                <p>更多</p>
              </TooltipContent>
            </Tooltip>
            <PopoverContent
              side="top"
              align="end"
              forceMount
              data-pm-overflow=""
              aria-hidden={!popoverOpen}
              className="w-auto p-1.5 data-[state=closed]:invisible data-[state=closed]:pointer-events-none data-[state=closed]:animate-none"
              onOpenAutoFocus={(e) => e.preventDefault()}
            >
              <div
                className="flex items-center gap-1.5"
                onClickCapture={(e) => {
                  // 点了菜单里的任何操作：先收起菜单（按钮仍挂载，随后打开的弹层显示在最上层）
                  if ((e.target as HTMLElement).closest('button, [role="button"], [role="switch"], [role="menuitem"], a')) setPopoverOpen(false)
                }}
              >
                {overflowItems.map((it) => (
                  <div key={it.key} className="shrink-0 flex items-center">
                    {it.node}
                  </div>
                ))}
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>
      {trailing && <div className="flex items-center gap-1.5 shrink-0">{trailing}</div>}
    </div>
  )
}
