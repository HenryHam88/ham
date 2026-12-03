/**
 * ModelSelector - 模型选择器（锚定 Popover + 搜索）
 *
 * 现代化设计：
 * - 非模态 Popover 锚定触发按钮，向上展开（右对齐），避免 Dialog 全屏遮罩
 * - 按渠道分组，标题与模型项使用统一栅格对齐
 * - 选中项使用柔和底色与右侧勾选标记
 * - 触发按钮：模型 logo + 模型名 + Chevron
 */

import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Check, ChevronDown, Cpu, Search } from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  conversationsAtom,
  selectedModelAtom,
  channelsAtom,
  channelsLoadedAtom,
  modelSelectorOpenAtom,
} from '@/atoms/chat-atoms'
import { useConversationModelOptional } from '@/hooks/useConversationSettings'
import { useConversationIdOptional } from '@/contexts/session-context'
import { inputToolbarControlHeightClass } from '@/components/ai-elements/input-toolbar-styles'
import { getModelLogo, getChannelLogo, DefaultLogo } from '@/lib/model-logo'
import { cn } from '@/lib/utils'
import { formatThinkingShortLabel, isThinkingActive, type Channel, type ModelOption, type ProviderType, type ThinkingControl, type ThinkingSelection } from '@proma/shared'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { ThinkingDepthPanel } from './ThinkingDepthPanel'
import { ChannelPlanQuotaBadge } from './ChannelPlanQuotaBadge'
import { getModelSelectorOptionVisualState } from './model-selector-visual-state'

/** 渠道标题与模型项共享的三列栅格，确保左右边距和文字起点一致。 */
const MODEL_SELECTOR_ROW_LAYOUT =
  'mx-1 grid w-[calc(100%-0.5rem)] grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-2 px-3'

interface ModelSelectorListIconProps {
  src: string
}

/** 使用固定外框吸收不同 Logo 素材的透明留白差异，保持列表中的视觉尺寸稳定。 */
function ModelSelectorListIcon({ src }: ModelSelectorListIconProps): React.ReactElement {
  return (
    <span
      className="flex size-6 shrink-0 items-center justify-center justify-self-center overflow-hidden rounded-md bg-muted/50"
      aria-hidden="true"
    >
      <img src={src} alt="" className="size-5 rounded-md object-contain" />
    </span>
  )
}

/** 从渠道列表构建扁平化的模型选项 */

/** 手机窄屏：模型按钮只显示模型名（渠道名在下拉列表里可见），避免挤占输入工具栏 */
function isNarrowViewport(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 599px)').matches
}

export function buildModelOptions(
  channels: Channel[],
  filterChannelId?: string,
  filterChannelIds?: string[],
  excludedProviders?: readonly ProviderType[],
): ModelOption[] {
  const options: ModelOption[] = []

  for (const channel of channels) {
    if (!channel.enabled) continue
    if (filterChannelId && channel.id !== filterChannelId) continue
    if (filterChannelIds && !filterChannelIds.includes(channel.id)) continue
    if (excludedProviders?.includes(channel.provider)) continue

    for (const model of channel.models) {
      if (!model.enabled) continue

      options.push({
        channelId: channel.id,
        channelName: channel.name,
        modelId: model.id,
        modelName: model.name,
        provider: channel.provider,
      })
    }
  }

  return options
}

/** 按渠道分组模型选项 */
function groupByChannel(options: ModelOption[]): Map<string, ModelOption[]> {
  const groups = new Map<string, ModelOption[]>()

  for (const option of options) {
    const key = option.channelId
    const group = groups.get(key) ?? []
    group.push(option)
    groups.set(key, group)
  }

  return groups
}

/** ModelSelector 可选属性 */
interface ModelSelectorProps {
  /** 仅显示此渠道的模型 */
  filterChannelId?: string
  /** 仅显示这些渠道的模型（多渠道过滤） */
  filterChannelIds?: string[]
  /** 外部选中模型（不传则用内部 selectedModelAtom） */
  externalSelectedModel?: { channelId: string; modelId: string } | null
  /** 外部选择回调 */
  onModelSelect?: (option: ModelOption) => void
  /** 触发按钮是否显示「渠道 · 模型」（默认只显示模型名） */
  showChannelInTrigger?: boolean
  /** 不在此选择器中显示的供应商（例如 Chat 暂不支持的协议） */
  excludedProviders?: readonly ProviderType[]
  /** 是否使用全局 modelSelectorOpenAtom 控制打开状态（用于外部拉起，如错误提示按钮） */
  useSharedOpenState?: boolean
  /** 合并的思考深度控制：提供时触发按钮显示「模型 · 深度」，手机上改为底部面板 */
  thinking?: ModelSelectorThinking
  /** 外部受控的打开状态（例如工具栏 🧠 按钮也要打开同一个面板） */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** 打开时定位到哪一部分 */
  focusSection?: 'models' | 'thinking'
}

export interface ModelSelectorThinking {
  control: ThinkingControl | undefined
  selection: ThinkingSelection | undefined
  onChange: (selection: ThinkingSelection) => void
  /** 新会话默认档位说明 */
  defaultHint?: string
  /** 正在运行，选择本轮结束后生效 */
  deferred?: boolean
  /** 清除本会话的显式选择（跟随默认）；未提供则不显示 */
  onReset?: () => void
}

export function ModelSelector({
  filterChannelId,
  filterChannelIds,
  externalSelectedModel,
  onModelSelect,
  showChannelInTrigger = false,
  excludedProviders,
  useSharedOpenState = false,
  thinking,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  focusSection = 'models',
}: ModelSelectorProps = {}): React.ReactElement {
  const [conversationModel, setConversationModel] = useConversationModelOptional()
  const conversationId = useConversationIdOptional()
  const setConversations = useSetAtom(conversationsAtom)
  const setGlobalModel = useSetAtom(selectedModelAtom)
  const channels = useAtomValue(channelsAtom)
  const channelsLoaded = useAtomValue(channelsLoadedAtom)
  const setChannels = useSetAtom(channelsAtom)
  const [localOpen, setLocalOpen] = React.useState(false)
  const [sharedOpen, setSharedOpen] = useAtom(modelSelectorOpenAtom)
  const open = controlledOpen ?? (useSharedOpenState ? sharedOpen : localOpen)
  const setOpen = controlledOnOpenChange ?? (useSharedOpenState ? setSharedOpen : setLocalOpen)
  const thinkingSectionRef = React.useRef<HTMLDivElement>(null)

  // 从 🧠 按钮打开时滚动到思考深度部分
  React.useEffect(() => {
    if (!open || focusSection !== 'thinking') return
    const timer = window.setTimeout(() => thinkingSectionRef.current?.scrollIntoView({ block: 'nearest' }), 60)
    return () => window.clearTimeout(timer)
  }, [open, focusSection])
  const [tooltipOpen, setTooltipOpen] = React.useState(false)
  const [search, setSearch] = React.useState('')

  // 外部模型优先 → per-conversation 模型
  const selectedModel = externalSelectedModel !== undefined ? externalSelectedModel : conversationModel

  // 每次打开 Popover 时刷新渠道列表，确保最新
  React.useEffect(() => {
    if (open) {
      window.electronAPI.listChannels().then(setChannels).catch(console.error)
      setSearch('')
    }
  }, [open, setChannels])

  const modelOptions = React.useMemo(
    () => buildModelOptions(channels, filterChannelId, filterChannelIds, excludedProviders),
    [channels, filterChannelId, filterChannelIds, excludedProviders],
  )
  const grouped = React.useMemo(() => groupByChannel(modelOptions), [modelOptions])

  // 搜索过滤
  const filteredGrouped = React.useMemo(() => {
    if (!search.trim()) return grouped

    const query = search.toLowerCase()
    const filtered = new Map<string, ModelOption[]>()

    for (const [channelId, options] of grouped.entries()) {
      const matchedOptions = options.filter(
        (o) =>
          o.modelName.toLowerCase().includes(query) ||
          o.channelName.toLowerCase().includes(query)
      )
      if (matchedOptions.length > 0) {
        filtered.set(channelId, matchedOptions)
      }
    }

    return filtered
  }, [grouped, search])

  // 扁平化过滤后的模型列表，用于键盘导航
  const flatOptions = React.useMemo(() => {
    const result: ModelOption[] = []
    for (const options of filteredGrouped.values()) {
      result.push(...options)
    }
    return result
  }, [filteredGrouped])

  // 键盘高亮索引
  const [highlightIndex, setHighlightIndex] = React.useState(-1)
  const itemRefs = React.useRef<Map<number, HTMLButtonElement>>(new Map())

  // 搜索变化时重置高亮
  React.useEffect(() => {
    setHighlightIndex(-1)
  }, [search])

  // 高亮项变化时滚动到可见区域
  React.useEffect(() => {
    if (highlightIndex < 0) return
    const el = itemRefs.current.get(highlightIndex)
    el?.scrollIntoView({ block: 'nearest' })
  }, [highlightIndex])

  // 查找当前选中的模型信息
  const currentModelInfo = React.useMemo(() => {
    if (!selectedModel) return null
    return modelOptions.find(
      (o) => o.channelId === selectedModel.channelId && o.modelId === selectedModel.modelId
    ) ?? null
  }, [selectedModel, modelOptions])

  // 保持上次有效的模型信息，避免渠道未加载时闪烁"选择模型"
  const stableModelInfoRef = React.useRef(currentModelInfo)
  if (currentModelInfo) stableModelInfoRef.current = currentModelInfo
  const displayModelInfo = currentModelInfo ?? stableModelInfoRef.current

  // Tooltip 必须始终保持 controlled 或 uncontrolled 之一。此前在 Popover 打开时传 false、关闭时传
  // undefined，Radix 会发出 controlled/uncontrolled 告警，且与模型 Popover 的 trigger 竞争焦点。
  React.useEffect(() => {
    if (open || !displayModelInfo) setTooltipOpen(false)
  }, [displayModelInfo, open])

  /** 选择模型并持久化到当前对话 */
  /** 合并面板（手机底部面板）里选完模型保持打开，便于接着调整思考深度 */
  const closeAfterSelect = (): void => {
    if (!(thinking && isNarrowViewport())) setOpen(false)
  }

  const handleSelect = (option: ModelOption): void => {
    if (onModelSelect) {
      onModelSelect(option)
      closeAfterSelect()
      return
    }

    // Chat 模式：写入 per-conversation Map + 同步全局默认值
    if (setConversationModel) {
      setConversationModel({ channelId: option.channelId, modelId: option.modelId })
    }
    setGlobalModel({ channelId: option.channelId, modelId: option.modelId })
    closeAfterSelect()

    // 将模型/渠道选择保存到当前对话元数据
    if (conversationId) {
      window.electronAPI
        .updateConversationModel(conversationId, option.modelId, option.channelId)
        .then((updated) => {
          setConversations((prev) =>
            prev.map((c) => (c.id === updated.id ? updated : c))
          )
        })
        .catch(console.error)
    }
  }

  /** 搜索框键盘导航 */
  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (flatOptions.length === 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlightIndex((prev) => (prev < flatOptions.length - 1 ? prev + 1 : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlightIndex((prev) => (prev > 0 ? prev - 1 : flatOptions.length - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const target = flatOptions[highlightIndex >= 0 ? highlightIndex : 0]
      if (target) handleSelect(target)
    }
  }

  if (channelsLoaded && modelOptions.length === 0) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground px-2 py-1">
        <Cpu className="size-3.5" />
        <span>暂无可用模型</span>
      </div>
    )
  }

  const thinkingControl = thinking?.control
  const thinkingShortLabel = thinkingControl ? formatThinkingShortLabel(thinkingControl, thinking?.selection) : undefined
  const thinkingActive = thinkingControl ? isThinkingActive(thinkingControl, thinking?.selection?.level) : false
  const useSheet = Boolean(thinking) && isNarrowViewport()
  const modelLabel = displayModelInfo
    ? (showChannelInTrigger && !isNarrowViewport() ? `${displayModelInfo.channelName} · ${displayModelInfo.modelName}` : displayModelInfo.modelName)
    : '选择模型'

  const searchBar = (
    <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-border/60">
      <Search className="size-4 text-muted-foreground/60 flex-shrink-0" />
      <input
        type="text"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={handleSearchKeyDown}
        placeholder="搜索模型..."
        className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/50"
        autoFocus={!useSheet && focusSection !== 'thinking'}
      />
    </div>
  )

  const modelList = (
    <>
        {/* 模型列表 */}
        <div className="max-h-[min(360px,55vh)] overflow-y-auto scrollbar-thin">
          {filteredGrouped.size === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              未找到模型
            </div>
          ) : (
            (() => {
              let flatIndex = 0
              return Array.from(filteredGrouped.entries()).map(([channelId, options]) => {
                const first = options[0]
                if (!first) return null
                const channel = channels.find((c) => c.id === channelId)

                return (
                  <div
                    key={channelId}
                    role="group"
                    aria-label={first.channelName}
                    className="border-b border-border/40 py-1 last:border-b-0"
                  >
                    {/* 渠道标题与模型行共用栅格，仅通过字号和色阶区分层级。 */}
                    <div className={cn(MODEL_SELECTOR_ROW_LAYOUT, 'min-h-7 py-0.5')}>
                      <ModelSelectorListIcon
                        src={channel ? getChannelLogo(channel) : DefaultLogo}
                      />
                      <span className="min-w-0 truncate text-xs font-medium text-muted-foreground/80">
                        {first.channelName}
                      </span>
                      {channel ? <ChannelPlanQuotaBadge channel={channel} /> : null}
                    </div>

                    {/* 该渠道下的模型列表 */}
                    {options.map((option) => {
                      const isSelected =
                        selectedModel?.channelId === option.channelId &&
                        selectedModel?.modelId === option.modelId
                      const currentFlatIndex = flatIndex++
                      const isHighlighted = currentFlatIndex === highlightIndex
                      const visualState = getModelSelectorOptionVisualState(isSelected, isHighlighted)

                      return (
                        <button
                          key={`${option.channelId}:${option.modelId}`}
                          ref={(el) => {
                            if (el) itemRefs.current.set(currentFlatIndex, el)
                            else itemRefs.current.delete(currentFlatIndex)
                          }}
                          type="button"
                          aria-pressed={isSelected}
                          data-pm-model-option={`${option.channelId}:${option.modelId}`}
                          onClick={() => handleSelect(option)}
                          onMouseEnter={() => setHighlightIndex(currentFlatIndex)}
                          className={cn(
                            MODEL_SELECTOR_ROW_LAYOUT,
                            'min-h-9 rounded-lg py-1.5 text-left transition-colors',
                            'hover:bg-accent/60 focus:outline-none focus-visible:bg-accent/70',
                            visualState === 'highlighted' && 'bg-accent/60',
                            visualState === 'selected' && 'bg-accent',
                          )}
                        >
                          <ModelSelectorListIcon
                            src={getModelLogo(option.modelId, option.provider)}
                          />
                          <span className={cn(
                            'min-w-0 truncate text-sm',
                            isSelected ? 'font-medium text-foreground' : 'text-foreground/80',
                          )}>
                            {option.modelName}
                          </span>
                          <span className="flex size-5 items-center justify-center" aria-hidden="true">
                            {isSelected ? <Check className="size-4 text-primary" strokeWidth={2.5} /> : null}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )
              })
            })()
          )}
        </div>
    </>
  )

  const thinkingPanel = thinking && thinkingControl && thinkingControl.kind !== 'none' ? (
    <div ref={thinkingSectionRef} className="border-t border-border/60">
      <ThinkingDepthPanel
        control={thinkingControl}
        selection={thinking.selection}
        onChange={thinking.onChange}
        defaultHint={thinking.defaultHint}
        deferred={thinking.deferred}
        onReset={thinking.onReset}
        className="pb-1.5"
      />
    </div>
  ) : thinking && thinkingControl?.kind === 'none' ? (
    <p className="border-t border-border/60 px-4 py-3 text-xs text-muted-foreground" data-pm-thinking-unsupported="">
      此模型不支持调节思考深度。自定义 / 中转渠道的模型可在 设置 › 模型配置 › 编辑 里声明或检测。
    </p>
  ) : null

  const triggerButton = (
    <button
      type="button"
      data-pm-model-trigger=""
      aria-label={thinkingShortLabel ? `模型：${displayModelInfo?.modelName ?? '未选择'}，思考：${thinkingShortLabel}` : undefined}
      className={cn(
        'model-selector-trigger flex items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors',
        'hover:bg-accent hover:text-foreground focus:outline-none focus-visible:bg-accent focus-visible:text-foreground',
        inputToolbarControlHeightClass,
      )}
      onClick={useSheet ? () => setOpen(true) : undefined}
    >
      {displayModelInfo ? (
        <img
          src={getModelLogo(displayModelInfo.modelId, displayModelInfo.provider)}
          alt={displayModelInfo.modelName}
          className="size-4 shrink-0 rounded object-cover"
        />
      ) : (
        <Cpu className="size-3.5 shrink-0" />
      )}
      <span className="min-w-0 max-w-[200px] truncate max-[599px]:max-w-[26vw]">{modelLabel}</span>
      {thinkingShortLabel ? (
        <span
          data-pm-thinking-label=""
          className={cn('flex shrink-0 items-center gap-0.5 whitespace-nowrap', thinkingActive ? 'text-primary' : 'text-muted-foreground/80')}
        >
          <span aria-hidden="true" className="text-muted-foreground/60">·</span>
          {thinkingShortLabel}
        </span>
      ) : null}
      <ChevronDown className="size-3 shrink-0" />
    </button>
  )

  if (useSheet) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        {triggerButton}
        <SheetContent
          side="bottom"
          hideClose
          className="pm-action-sheet pm-model-thinking-sheet flex max-h-[88dvh] flex-col gap-0 rounded-t-2xl p-0"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => e.preventDefault()}
          data-pm-model-sheet=""
        >
          <div className="mx-auto mb-1 mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30" aria-hidden="true" />
          <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-1">
            <SheetTitle className="text-base">模型与思考</SheetTitle>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md px-2.5 py-1 text-sm font-medium text-primary hover:bg-accent"
              data-pm-model-sheet-done=""
            >
              完成
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
            {searchBar}
            <div className={cn('overflow-y-auto scrollbar-thin', thinkingControl && thinkingControl.kind !== 'none' ? 'max-h-[34dvh]' : 'max-h-[60dvh]')} data-pm-model-list="">
              {modelList}
            </div>
            {thinkingPanel}
          </div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* 触发按钮 */}
      <Tooltip
        open={tooltipOpen}
        onOpenChange={(nextOpen) => setTooltipOpen(nextOpen && !open && Boolean(displayModelInfo))}
      >
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            {triggerButton}
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">渠道：{displayModelInfo?.channelName}</TooltipContent>
      </Tooltip>

      {/* 模型选择 Popover — 锚定触发按钮，向上展开（end 对齐，内容向左上延伸）。
          宽度优先让模型名称完整显示，并在窄窗口内保留 12px 的安全边距。 */}
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        collisionPadding={12}
        className="w-[min(400px,calc(100vw-24px))] p-0"
        aria-label={thinkingPanel ? '选择模型与思考深度' : '选择模型'}
        data-pm-model-popover=""
      >
        {searchBar}
        <div className={cn('overflow-y-auto scrollbar-thin', thinkingPanel ? 'max-h-[min(260px,36vh)]' : 'max-h-[min(360px,55vh)]')}>
          {modelList}
        </div>
        {thinkingPanel}
      </PopoverContent>
    </Popover>
  )
}
