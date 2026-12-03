/**
 * 移动端外壳（复用桌面版 LeftSidebar / MainArea / RightSidePanel / SettingsPanel 组件，只重排布局）。
 */
import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import { openPreviewInStore } from '@/components/diff/preview-opener'
import { LeftSidebar } from '@/components/app-shell/LeftSidebar'
import { RightSidePanel } from '@/components/app-shell/RightSidePanel'
import { MainArea } from '@/components/tabs/MainArea'
import { SettingsPanel } from '@/components/settings/SettingsPanel'
import { WorkspaceMemoryChangeObserver } from '@/components/agent-skills/WorkspaceMemoryChangeObserver'
import { Toaster } from '@/components/ui/sonner'
import { appModeAtom } from '@/atoms/app-mode'
import { activeViewAtom, type ActiveView } from '@/atoms/active-view'
import { settingsOpenAtom } from '@/atoms/settings-tab'
import { sidebarCollapsedAtom } from '@/atoms/tab-atoms'
import { agentSessionsAtom, currentAgentSessionIdAtom, currentSessionSidePanelOpenAtom } from '@/atoms/agent-atoms'
import { currentConversationIdAtom, conversationsAtom } from '@/atoms/chat-atoms'
import { automationFormAtom } from '@/atoms/automation-atoms'
import { researchProjectIdAtom, researchTabAtom, researchTitleAtom, type ResearchTab } from '@/atoms/research-atoms'
import { useProjectActions } from '@/hooks/useProjectActions'
import { useOpenSession } from '@/hooks/useOpenSession'
import { useCreateSession } from '@/hooks/useCreateSession'
import { cn } from '@/lib/utils'
import { ArrowLeft, CalendarDays, MessageSquare, Settings, Sparkles, Menu, MoreHorizontal } from 'lucide-react'
import { MobileActionSheet } from './MobileActionSheet'
import { MobileDrawer, setDrawerProgressForTest } from './MobileDrawer'
import { runMobileBackHandlers } from '../mobile-back'

type Layout = 'phone' | 'tablet'
type Screen = 'list' | 'detail'

interface NavItem { key: 'conversations' | 'planning' | 'agent-skills' | 'settings'; label: string; icon: React.ComponentType<{ className?: string }> }
const NAV: NavItem[] = [
  { key: 'conversations', label: '会话', icon: MessageSquare },
  { key: 'planning', label: '计划', icon: CalendarDays },
  { key: 'agent-skills', label: '技能', icon: Sparkles },
  { key: 'settings', label: '设置', icon: Settings },
]

function haptic(): void {
  try { (window as unknown as { PromaAndroid?: { haptic: (k: string) => void } }).PromaAndroid?.haptic('tap') } catch { /* 网页环境 */ }
}

export function MobileAppShell({ layout }: { layout: Layout }): React.ReactElement {
  const appMode = useAtomValue(appModeAtom)
  const jotaiStore = useStore()
  const [activeView, setActiveView] = useAtom(activeViewAtom)
  const [settingsOpen, setSettingsOpen] = useAtom(settingsOpenAtom)
  const [sidebarCollapsed, setSidebarCollapsed] = useAtom(sidebarCollapsedAtom)
  const currentSessionId = useAtomValue(currentAgentSessionIdAtom)
  const currentConversationId = useAtomValue(currentConversationIdAtom)
  const [panelOpen, setPanelOpen] = useAtom(currentSessionSidePanelOpenAtom)
  const automationForm = useAtomValue(automationFormAtom)
  const sessions = useAtomValue(agentSessionsAtom)
  const conversations = useAtomValue(conversationsAtom)
  const { workspaces, currentWorkspaceId } = useProjectActions()
  const currentWorkspace = workspaces.find((w) => w.id === currentWorkspaceId)
  const openSession = useOpenSession()
  const { createAgent, createChat } = useCreateSession()
  const setAppModeAtom = useSetAtom(appModeAtom)
  const [screen, setScreen] = React.useState<Screen>('list')
  const researchTitle = useAtomValue(researchTitleAtom)
  const setResearchProject = useSetAtom(researchProjectIdAtom)
  const setResearchTab = useSetAtom(researchTabAtom)
  const [drawerOpen, setDrawerOpen] = React.useState(false)
  const selectedId = appMode === 'agent' ? currentSessionId : currentConversationId

  const [sheetOpen, setSheetOpen] = React.useState(false)
  // 移动端侧栏永不折叠（列表页 / 抽屉中完整显示）：折叠后的桌面图标条在手机上会铺满整屏。
  // 外接键盘的「切换侧边栏」快捷键或旧版本保存的折叠状态都会在这里被立即还原。
  React.useEffect(() => { if (sidebarCollapsed) setSidebarCollapsed(false) }, [sidebarCollapsed, setSidebarCollapsed])

  // 选中会话 / 打开定时任务表单 → 进入详情页；抽屉自动收起
  const prevSelected = React.useRef(selectedId)
  const prevMode = React.useRef(appMode)
  React.useEffect(() => {
    // 在列表页切换 Agent / Chat 只换列表内容，不自动跳进该模式上次打开的会话
    if (appMode !== prevMode.current) {
      prevMode.current = appMode
      if (layout === 'phone' && selectedId !== prevSelected.current) setPanelOpen(false)
      prevSelected.current = selectedId
      return
    }
    if (selectedId && selectedId !== prevSelected.current) {
      setScreen('detail'); setDrawerOpen(false)
      // 手机上切换会话时先显示对话本身，工作区面板需要时再从标题行 / 「⋯」打开
      if (layout === 'phone' && prevSelected.current) setPanelOpen(false)
    }
    prevSelected.current = selectedId
  }, [selectedId, appMode])
  React.useEffect(() => { if (automationForm.open) { setScreen('detail'); setDrawerOpen(false) } }, [automationForm.open])
  React.useEffect(() => { setDrawerOpen(false) }, [activeView, settingsOpen])
  // 测试 / 截图钩子
  React.useEffect(() => {
    const w = window as unknown as { __promaDrawer?: unknown }
    w.__promaDrawer = { open: () => setDrawerOpen(true), close: () => setDrawerOpen(false), progress: setDrawerProgressForTest }
    return () => { delete w.__promaDrawer }
  }, [])

  // 返回键：设置 → 右侧面板 → 抽屉 → 详情回列表 → 非会话视图回会话
  React.useEffect(() => {
    const w = window as unknown as { __promaMobileBack?: () => boolean }
    w.__promaMobileBack = () => {
      // 页面内部注册的返回处理（如设置详情页 → 设置列表）优先
      if (runMobileBackHandlers()) return true
      // 打开中的浮动菜单 / Popover（手机上显示为底部弹层）：返回键关闭
      const popper = document.querySelector('[data-radix-popper-content-wrapper]:not(:has([role="tooltip"]))')
      if (popper) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); (popper.firstElementChild as HTMLElement | null)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return true }
      if (sheetOpen) { setSheetOpen(false); return true }
      if (settingsOpen) { setSettingsOpen(false); return true }
      if (panelOpen) { setPanelOpen(false); return true }
      if (drawerOpen) { setDrawerOpen(false); return true }
      if (activeView !== 'conversations') { setActiveView('conversations'); return true }
      return false
    }
    return () => { delete w.__promaMobileBack }
  }, [settingsOpen, panelOpen, drawerOpen, sheetOpen, screen, activeView, layout, setSettingsOpen, setPanelOpen, setActiveView])

  // 通知 / 快捷方式 / 磁贴的路由：session:<id>、new:agent、new:chat、preview:<id>|<path>
  React.useEffect(() => {
    const w = window as unknown as { __promaOpenRoute?: (r: string) => void }
    w.__promaOpenRoute = (route: string) => {
      // preview:<agentSessionId>|<绝对路径>：打开 Agent 会话并预览其中的文件（分享进来的文件 / 宿主截图自查用）
      if (route.startsWith('preview:')) {
        const [sid, filePath] = route.slice(8).split('|')
        if (!sid || !filePath) return
        w.__promaOpenRoute?.(`session:${sid}`)
        setTimeout(() => openPreviewInStore(jotaiStore, sid, { filePath, previewOnly: true, readOnly: true }), 300)
        return
      }
      setSettingsOpen(false)
      setActiveView('conversations')
      if (route === 'research' || route.startsWith('research:')) {
        // research | research:<项目ID>[:<子页>]（科研流程的通知 / 截图测试）
        const [, id, tab] = route.split(':')
        setActiveView('research'); setResearchProject(id || null)
        if (tab) setResearchTab(tab as ResearchTab)
        setScreen('detail'); return
      }
      if (route.startsWith('session:')) {
        const id = route.slice(8)
        const sess = sessions.find((x) => x.id === id)
        if (sess) {
          setAppModeAtom('agent')
          openSession('agent', id, sess.title || '会话', { bypassSettingsGuard: true })
        } else {
          const conv = conversations.find((x) => x.id === id)
          if (conv) { setAppModeAtom('chat'); openSession('chat', id, conv.title || '对话', { bypassSettingsGuard: true }) }
        }
        setScreen('detail')
      } else if (route === 'new:agent') {
        setAppModeAtom('agent')
        void createAgent().then(() => setScreen('detail'))
      } else if (route === 'new:chat') {
        setAppModeAtom('chat')
        void createChat().then(() => setScreen('detail'))
      }
    }
    return () => { delete w.__promaOpenRoute }
  }, [setActiveView, setSettingsOpen, sessions, conversations, openSession, createAgent, createChat, setAppModeAtom, jotaiStore])
  }, [setActiveView, setSettingsOpen, sessions, conversations, openSession, createAgent, createChat, setAppModeAtom, setResearchProject, setResearchTab])

  const title = React.useMemo(() => {
    if (activeView === 'planning') return '计划'
    if (activeView === 'agent-skills') return '技能与记忆'
    if (activeView === 'vault') return 'Obsidian'
    if (activeView === 'research') return researchTitle
    if (appMode === 'agent') return sessions.find((s) => s.id === currentSessionId)?.title || '新会话'
    return conversations.find((c) => c.id === currentConversationId)?.title || '新对话'
  }, [activeView, appMode, sessions, currentSessionId, conversations, currentConversationId, researchTitle])

  const onNav = (key: NavItem['key']): void => {
    haptic()
    if (key === 'settings') { setSettingsOpen(true); return }
    setSettingsOpen(false)
    setActiveView(key as ActiveView)
    // 从其他页面回到「会话」时保持离开前的列表 / 详情状态
  }

  // 手机：会话页即主视图（不再有列表页），侧栏收进左侧抽屉；底部导航只在平板保留
  const showBottomNav = layout === 'tablet'
  const canOpenPanel = appMode === 'agent' && !!currentSessionId && activeView === 'conversations'
  const navActive: NavItem['key'] = settingsOpen ? 'settings' : (activeView === 'vault' || activeView === 'research' ? 'conversations' : activeView)
  const isPhoneChat = layout === 'phone' && activeView === 'conversations'
  void screen

  return (
    <div className={cn('pm-mobile-shell shell-bg flex h-full w-full flex-col overflow-hidden bg-background', `pm-layout-${layout}`)} style={{ height: 'var(--pm-vh, 100dvh)' }}>
      <div className={cn('relative flex min-h-0 flex-1', settingsOpen && 'hidden')}>
        {/* 平板：会话栏常驻 */}
        {layout === 'tablet' && (
          <div className="relative z-[60] flex-shrink-0 border-r border-border/70" style={{ width: 300 }}>
            <LeftSidebar width={300} noTransition />
          </div>
        )}
        <div className="relative z-[60] flex min-w-0 flex-1 flex-col">
          {/* 手机：统一顶栏（含欢迎页 / 空会话），避免 ☰ ⋯ 浮在内容上；会话标题在此显示，内层 ChatHeader 隐藏 */}
          {layout === 'phone' ? (
            <header className="pm-topbar flex h-12 flex-shrink-0 items-center gap-1 border-b border-border/70 bg-background/95 px-1 backdrop-blur">
              <button type="button" aria-label="打开侧栏" data-drawer-handle data-testid="pm-menu" className="pm-icon-btn pm-float-btn" onClick={() => { haptic(); setDrawerOpen(true) }}><Menu className="size-5" /></button>
              <div className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium" data-testid="pm-title" data-title={title}>{title}</div>
              {activeView === 'conversations' && (
                <button type="button" aria-label="更多操作" data-testid="pm-more" className="pm-icon-btn pm-float-btn" onClick={() => { haptic(); setSheetOpen(true) }}><MoreHorizontal className="size-5" /></button>
              )}
            </header>
          ) : (
            <header className="pm-topbar flex h-12 flex-shrink-0 items-center gap-1 border-b border-border/70 bg-background/95 px-1 backdrop-blur">
              <div className="min-w-0 flex-1 truncate px-1 text-[15px] font-medium" data-testid="pm-title" data-title={title}>{activeView === 'conversations' ? '' : title}</div>
              {activeView === 'conversations' && (
                <button type="button" aria-label="更多操作" data-testid="pm-more" className="pm-icon-btn" onClick={() => { haptic(); setSheetOpen(true) }}><MoreHorizontal className="size-5" /></button>
              )}
            </header>
          )}
          <div className="pm-main relative min-h-0 flex-1">
            <MainArea />
          </div>
        </div>

        {/* 右侧工作区面板 → 全屏页（手机）/ 右侧覆盖层（平板） */}
        {canOpenPanel && panelOpen && (
          <div className={cn('pm-panel-sheet fixed top-0 bottom-0 right-0 z-[80] flex flex-col bg-background shadow-2xl', layout === 'phone' ? 'left-0' : 'w-[min(560px,75vw)] border-l border-border')}>
            <div className="flex h-12 flex-shrink-0 items-center gap-1 border-b border-border/70 px-1.5">
              <button type="button" aria-label="关闭工作区面板" className="pm-icon-btn" onClick={() => setPanelOpen(false)}><ArrowLeft className="size-5" /></button>
              <div className="flex-1 truncate text-[15px] font-medium">工作区</div>
            </div>
            <div className="pm-panel-host min-h-0 flex-1 overflow-hidden">
              <RightSidePanel width={layout === 'phone' ? window.innerWidth : Math.min(560, window.innerWidth * 0.75)} />
            </div>
          </div>
        )}

        {/* 手机侧滑抽屉：会话、项目、计划（Todo / 日程 / 定时任务）、技能（MCP/Skills）、设置（左下角） */}
        {layout === 'phone' && (
          <MobileDrawer open={drawerOpen} onOpenChange={setDrawerOpen}>
            <LeftSidebar width={Math.min(360, Math.round(window.innerWidth * 0.84))} noTransition />
          </MobileDrawer>
        )}
        <Toaster position="top-center" offset={{ top: 56 }} />
      </div>

      {settingsOpen && (
        <div className="relative z-[60] min-h-0 flex-1">
          <SettingsPanel onClose={() => setSettingsOpen(false)} />
        </div>
      )}

      {showBottomNav ? (
        <nav className="pm-bottom-nav flex h-14 flex-shrink-0 items-stretch border-t border-border/70 bg-background/95 backdrop-blur" aria-label="主导航">
          {NAV.map((n) => {
            const Icon = n.icon
            const active = navActive === n.key
            return (
              <button key={n.key} type="button" aria-current={active ? 'page' : undefined} data-testid={`pm-nav-${n.key}`}
                className={cn('flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] transition-colors', active ? 'text-primary' : 'text-muted-foreground')}
                onClick={() => onNav(n.key)}>
                <Icon className="size-5" />
                <span>{n.label}</span>
              </button>
            )
          })}
        </nav>
      ) : null}
      <MobileActionSheet open={sheetOpen} onOpenChange={setSheetOpen} appMode={appMode}
        agentSessionId={appMode === 'agent' && currentSessionId ? currentSessionId : null}
        onNewSession={() => { void (appMode === 'agent' ? createAgent() : createChat()) }} />
      {currentWorkspace && <WorkspaceMemoryChangeObserver workspaceSlug={currentWorkspace.slug} />}
    </div>
  )
}
