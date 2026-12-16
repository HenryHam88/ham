/**
 * SettingsPanel - 设置面板
 *
 * 在应用主工作区中展示左侧导航和右侧 ScrollArea 内容区域。
 * 使用 Jotai atom 管理当前标签页状态，保持已有设置项与分组顺序。
 */

import * as React from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { cn } from "@/lib/utils";
import { detectIsAndroidLocal, detectIsTouchPrimary, detectIsWindows } from "@/lib/platform";
import { useMobileBackHandler } from "@/lib/mobile-back";
import { AndroidAboutSettings } from "./AndroidAboutSettings";
import { ResearchSettingsPanel } from "./ResearchSettingsPanel";
import { AiConfigBackupSettings } from "./AiConfigBackupSettings";
import { LanguageLearningSettings } from './LanguageLearningSettings';
import { ChevronRight } from "lucide-react";
import { getWindowTitlebarDragInsetStyle } from "@/lib/window-titlebar-layout";
import {
  Settings,
  Radio,
  Eye,
  Palette,
  Info,
  Globe,
  ImagePlus,
  Network,
  FlaskConical,
  ArchiveRestore,
  Languages,
  BookOpen,
  Bot,
  GraduationCap,
  ArrowLeft,
  Keyboard,
  Mic,
  HardDriveDownload,
  HardDrive,
  Smartphone,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ShortcutKeycaps } from "@/components/shortcuts/ShortcutKeycaps";
import {
  settingsTabAtom,
  channelFormDirtyAtom,
  settingsCloseRequestedAtom,
  settingsOpenAtom,
  settingsPendingSessionNavigationAtom,
  type SettingsSessionNavigation,
} from "@/atoms/settings-tab";
import type { SettingsTab } from "@/atoms/settings-tab";
import { activeViewAtom } from "@/atoms/active-view";
import { automationFormAtom } from "@/atoms/automation-atoms";
import { hasUpdateAtom } from "@/atoms/updater";
import { hasEnvironmentIssuesAtom } from "@/atoms/environment";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ChannelSettings } from "./ChannelSettings";
import { VisionRelaySettings } from "./VisionRelaySettings";
import { GeneralSettings } from "./GeneralSettings";
import { ProxySettings } from "./ProxySettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { AboutSettings } from "./AboutSettings";
import { PromptSettings } from "./PromptSettings";
import { BotHubSettings } from "./BotHubSettings";
import { ShortcutSettings } from "./ShortcutSettings";
import { VoiceInputSettings } from "./VoiceInputSettings";
import { MigrationSettings } from "./MigrationSettings";
import { StorageSettings } from "./StorageSettings";
import { OnboardingSettings } from "./OnboardingSettings";
import { AndroidLocalSettings } from "./AndroidLocalSettings";
import { WebSearchSettings } from "./WebSearchSettings";
import { ImageGenSettings } from "./ImageGenSettings";
import { SubagentSettings } from "./SubagentSettings";
import { useOpenSession } from '@/hooks/useOpenSession'

/** 设置 Tab 定义 */
interface TabItem {
  id: SettingsTab;
  label: string;
  icon: React.ReactNode;
}

/** 基础 Tabs（所有模式都有） */
const BASE_TABS: TabItem[] = [
  { id: "general", label: "通用设置", icon: <Settings size={16} /> },
  { id: "channels", label: "模型配置", icon: <Radio size={16} /> },
  { id: "vision-relay", label: "视觉助手", icon: <Eye size={16} /> },
  { id: "prompts", label: "提示词管理", icon: <BookOpen size={16} /> },
  { id: "proxy", label: "代理设置", icon: <Globe size={16} /> },
];

const BOTS_TAB: TabItem = {
  id: "bots",
  label: "远程连接",
  icon: <Bot size={16} />,
};
const SHORTCUTS_TAB: TabItem = {
  id: "shortcuts",
  label: "快捷键管理",
  icon: <Keyboard size={16} />,
};
const ONBOARDING_TAB: TabItem = {
  id: "onboarding",
  label: "HAM 新手引导",
  icon: <GraduationCap size={16} />,
};
const VOICE_INPUT_TAB: TabItem = {
  id: "voice-input",
  label: "语音输入",
  icon: <Mic size={16} />,
};
/** 安卓本地版专属：Ubuntu、权限、后台运行、Agent 浏览器 */
const ANDROID_LOCAL_TAB: TabItem = {
  id: "android-local",
  label: "本机（安卓）",
  icon: <Smartphone size={16} />,
};
/** 联网搜索、生图模型（安卓在「本机」分组，桌面在模型设置之后） */
const WEB_SEARCH_TAB: TabItem = { id: "web-search", label: "联网搜索", icon: <Globe size={16} /> };
const IMAGE_GEN_TAB: TabItem = { id: "image-gen", label: "生图模型", icon: <ImagePlus size={16} /> };
/** 子代理（Agent 并行派活） */
const SUBAGENTS_TAB: TabItem = { id: "subagents", label: "子代理", icon: <Network size={16} /> };
const RESEARCH_TAB: TabItem = { id: "research", label: "科研", icon: <FlaskConical size={16} /> };
/** 尾部 Tabs */
const TAIL_TABS: TabItem[] = [
  { id: "backup", label: "配置备份", icon: <ArchiveRestore size={16} /> },
  { id: "migration", label: "数据迁移", icon: <HardDriveDownload size={16} /> },
  { id: "storage", label: "磁盘管理", icon: <HardDrive size={16} /> },
  { id: "appearance", label: "外观设置", icon: <Palette size={16} /> },
  { id: "language", label: "语言与学习", icon: <Languages size={16} /> },
  ONBOARDING_TAB,
  { id: "about", label: "关于/更新", icon: <Info size={16} /> },
];

/** 根据标签页 id 渲染对应内容 */
function renderTabContent(tab: SettingsTab): React.ReactElement {
  switch (tab) {
    case "general":
      return <GeneralSettings />;
    case "channels":
      return <ChannelSettings />;
    case "vision-relay":
      return <VisionRelaySettings />;
    case "prompts":
      return <PromptSettings />;
    case "proxy":
      return <ProxySettings />;
    case "appearance":
      return <AppearanceSettings />;
    case "about":
      return detectIsAndroidLocal() ? <AndroidAboutSettings /> : <AboutSettings />;
    case "bots":
      return <BotHubSettings />;
    case "shortcuts":
      return <ShortcutSettings />;
    case "voice-input":
      return <VoiceInputSettings />;
    case "backup":
      return <AiConfigBackupSettings />;
    case "language":
      return <LanguageLearningSettings />;
    case "migration":
      return <MigrationSettings />;
    case "storage":
      return <StorageSettings />;
    case "onboarding":
      return <OnboardingSettings />;
    case "android-local":
      return <AndroidLocalSettings />;
    case "web-search":
      return <WebSearchSettings />;
    case "image-gen":
      return <ImageGenSettings />;
    case "subagents":
      return <SubagentSettings />;
    case "research":
      return <ResearchSettingsPanel />;
    default:
      return <GeneralSettings />;
  }
}

interface SettingsPanelProps {
  onClose?: () => void;
}

export function SettingsPanel({
  onClose,
}: SettingsPanelProps): React.ReactElement {
  const isWindows = React.useMemo(() => detectIsWindows(), [])
  const [activeTab, setActiveTab] = useAtom(settingsTabAtom);
  const channelFormDirty = useAtomValue(channelFormDirtyAtom);
  const [closeRequested, setCloseRequested] = useAtom(settingsCloseRequestedAtom);
  const [pendingSessionNavigation, setPendingSessionNavigation] = useAtom(settingsPendingSessionNavigationAtom);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setActiveView = useSetAtom(activeViewAtom);
  const setAutomationForm = useSetAtom(automationFormAtom);
  const hasUpdate = useAtomValue(hasUpdateAtom);
  const hasEnvironmentIssues = useAtomValue(hasEnvironmentIssuesAtom);
  const openSession = useOpenSession()
  /** 统一的退出拦截对话框状态 */
  type PendingAction =
    | { type: 'tab'; tabId: SettingsTab }
    | { type: 'close' }
    | { type: 'session'; navigation: SettingsSessionNavigation }
    | null
  const [pendingAction, setPendingAction] = React.useState<PendingAction>(null)
  const showNavDialog = pendingAction !== null

  /** 执行待处理的操作 */
  const executePendingAction = (): void => {
    if (!pendingAction) return
    if (pendingAction.type === 'tab') {
      setActiveTab(pendingAction.tabId)
    } else if (pendingAction.type === 'session') {
      openSession(
        pendingAction.navigation.type,
        pendingAction.navigation.sessionId,
        pendingAction.navigation.title,
        {
          bypassSettingsGuard: true,
          onOpened: pendingAction.navigation.onOpened,
        },
      )
    } else {
      onClose?.()
    }
    setPendingAction(null)
  }

  /** 取消待处理的操作 */
  const cancelPendingAction = (): void => {
    setPendingAction(null)
  }

  /** 切换标签页时检测是否有未保存内容 */
  const handleTabChange = (tabId: SettingsTab): void => {
    if (tabId === activeTab) return
    if (activeTab === 'channels' && channelFormDirty) {
      setPendingAction({ type: 'tab', tabId })
      return
    }
    setActiveTab(tabId)
  }

  /** 关闭设置面板时检测是否有未保存内容 */
  const handleClose = React.useCallback((): void => {
    if (activeTab === 'channels' && channelFormDirty) {
      setPendingAction({ type: 'close' })
      return
    }
    onClose?.()
  }, [activeTab, channelFormDirty, onClose])

  /** 按 ESC 退出设置面板：window 级监听确保焦点在设置面板内任何位置（含 body）都生效；
   *  Radix 弹层（Select 下拉/AlertDialog/Popover 等）处理 ESC 时会 preventDefault，
   *  此时交给弹层自行关闭，不退出设置。 */
  React.useEffect(() => {
    const handleWindowKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (e.defaultPrevented) return
      handleClose()
    }
    window.addEventListener('keydown', handleWindowKeyDown)
    return () => window.removeEventListener('keydown', handleWindowKeyDown)
  }, [handleClose])

  // 左侧会话点击在渠道表单有未保存内容时，由 useOpenSession 暂存目标并交给此处确认。
  React.useEffect(() => {
    if (!pendingSessionNavigation) return
    setPendingAction({ type: 'session', navigation: pendingSessionNavigation })
    setPendingSessionNavigation(null)
  }, [pendingSessionNavigation, setPendingSessionNavigation])

  // Cmd+W 等外部关闭请求：弹出确认对话框
  React.useEffect(() => {
    if (closeRequested && activeTab === 'channels') {
      setPendingAction({ type: 'close' })
      setCloseRequested(false)
    }
  }, [closeRequested, activeTab, setCloseRequested])

  // 通用设置导航；Agent Skills / MCP 独立在侧边栏能力中心管理。
  // 安卓本地版：桌面听写（语音输入）不可用，用输入法自带的语音；触屏设备没有实体键盘，不显示快捷键管理。
  const tabs = React.useMemo(() => {
    const android = detectIsAndroidLocal();
    const touch = detectIsTouchPrimary();
    return [
      ...BASE_TABS,
      // 桌面版：联网搜索 / 生图模型 / 子代理放在模型相关设置之后（安卓版在「本机」分组里）
      ...(android ? [] : [WEB_SEARCH_TAB, IMAGE_GEN_TAB, SUBAGENTS_TAB]),
      ...(android ? [] : [VOICE_INPUT_TAB]),
      BOTS_TAB,
      RESEARCH_TAB,
      ...(touch ? [] : [SHORTCUTS_TAB]),
      ...TAIL_TABS,
    ];
  }, []);
  /** 手机设置列表分组（窄屏）；宽屏仍用上面的平铺顺序 */
  const narrowGroups = React.useMemo(() => {
    const byId = new Map(tabs.map((t) => [t.id, t]));
    const pick = (ids: SettingsTab[]): TabItem[] => ids.map((id) => byId.get(id)).filter((t): t is TabItem => !!t);
    return [
      { title: "常用", items: pick(["general", "channels", "appearance", "language"]) },
      ...(detectIsAndroidLocal() ? [{ title: "本机", items: [ANDROID_LOCAL_TAB, WEB_SEARCH_TAB, IMAGE_GEN_TAB, SUBAGENTS_TAB] }] : []),
      { title: "Agent 与模型", items: pick(["web-search", "image-gen", "subagents", "research", "prompts", "vision-relay", "proxy", "voice-input", "bots"]) },
      { title: "数据", items: pick(["backup", "migration", "storage"]) },
      { title: "帮助", items: pick(["shortcuts", "onboarding", "about"]) },
    ].filter((g) => g.items.length > 0);
  }, [tabs]);
  // 宽屏导航保留安卓专属页（放最前）
  const wideTabs = React.useMemo(() => (detectIsAndroidLocal() ? [ANDROID_LOCAL_TAB, WEB_SEARCH_TAB, IMAGE_GEN_TAB, SUBAGENTS_TAB, ...tabs] : tabs), [tabs]);

  // 窄屏（手机）：列表 → 详情 两级导航；md 以上保持桌面左右分栏
  const [isNarrow, setIsNarrow] = React.useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 767px)').matches)
  const [narrowPane, setNarrowPane] = React.useState<'list' | 'detail'>('list')
  React.useEffect(() => {
    const mq = window.matchMedia?.('(max-width: 767px)')
    if (!mq) return
    const on = (): void => setIsNarrow(mq.matches)
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  const activeTabLabel = wideTabs.find((t) => t.id === activeTab)?.label ?? '设置'
  // 系统返回键：详情页先回到设置列表
  useMobileBackHandler(isNarrow && narrowPane === 'detail', () => { setNarrowPane('list'); return true })
  const showList = !isNarrow || narrowPane === 'list'
  const showDetail = !isNarrow || narrowPane === 'detail'

  return (
    <div className="flex h-full min-h-0 flex-col bg-content-area text-foreground">
      <div className={cn("relative h-[35px] flex-shrink-0 bg-[hsl(var(--sidebar-surface))]", isNarrow && "hidden")}>
        <div
          aria-hidden="true"
          className="titlebar-drag-region pointer-events-none absolute inset-y-0 left-0"
          style={getWindowTitlebarDragInsetStyle(isWindows)}
        />
      </div>

      {/* 主体：左导航 + 右内容 */}
      <div className="flex flex-1 min-h-0">
        {/* 左侧 Tab 导航 */}
        {showList && <div className={cn("flex h-full min-h-0 flex-shrink-0 flex-col bg-[hsl(var(--sidebar-surface))]", isNarrow ? "w-full" : "w-[277px] border-r border-border/80 dark:border-border/70")}>
          {isNarrow ? (
            <nav className="flex flex-1 flex-col overflow-y-auto px-4 pb-6 scrollbar-thin" aria-label="设置">
              <div className="flex items-center gap-1 pb-2 pt-3">
                {onClose && (
                  <button type="button" aria-label="关闭设置" data-testid="pm-settings-close" onClick={handleClose} className="-ml-2 inline-flex size-11 items-center justify-center rounded-xl active:bg-muted">
                    <ArrowLeft className="size-5" />
                  </button>
                )}
                <h1 className="text-[26px] font-semibold tracking-tight">设置</h1>
              </div>
              {narrowGroups.map((g) => (
                <section key={g.title} className="mt-4">
                  <h2 className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">{g.title}</h2>
                  <div className="settings-card overflow-hidden rounded-xl bg-background/60 dark:bg-muted/30">
                    {g.items.map((tab, i) => (
                      <button key={tab.id} type="button" data-testid={`pm-settings-${tab.id}`}
                        onClick={() => { handleTabChange(tab.id); setNarrowPane('detail') }}
                        className={cn("flex min-h-[52px] w-full items-center gap-3 px-4 text-left text-[15px] active:bg-muted", i > 0 && "border-t border-border/40")}>
                        <span className="text-muted-foreground">{tab.icon}</span>
                        <span className="flex-1">{tab.label}</span>
                        {tab.id === "about" && (hasUpdate || hasEnvironmentIssues) && <span className="h-2 w-2 rounded-full bg-red-500" />}
                        <ChevronRight size={16} className="text-muted-foreground/60" />
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </nav>
          ) : (<>
          <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-3 pt-5 scrollbar-thin">
            {wideTabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => { handleTabChange(tab.id); if (isNarrow) setNarrowPane('detail') }}
                className={cn(
                  "flex items-center gap-2 rounded-md px-3 py-2.5 text-sm transition-colors",
                  activeTab === tab.id
                    ? "bg-muted text-foreground font-medium"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                )}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {tab.id === "about" && (hasUpdate || hasEnvironmentIssues) && (
                  <span className="w-2 h-2 rounded-full bg-red-500" />
                )}
              </button>
            ))}
          </nav>
          <div className="flex-shrink-0 p-3">
            <button
              onClick={handleClose}
              className="group flex w-full items-center gap-2 rounded-md px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-background/60 hover:text-foreground"
            >
              <ArrowLeft size={16} />
              <span>返回</span>
              <span aria-hidden="true" className="ml-auto inline-flex opacity-0 transition-opacity group-hover:opacity-100">
                <ShortcutKeycaps accelerator="Esc" />
              </span>
            </button>
          </div>
          </>)}
        </div>}

        {/* 右侧内容区域（窄屏为全屏详情页，顶部带返回） */}
        {showDetail && <div className="flex min-w-0 flex-1 flex-col">
          {isNarrow && (
            <div className="flex h-12 flex-shrink-0 items-center gap-1 border-b border-border/70 px-1.5">
              <button type="button" aria-label="返回设置列表" onClick={() => setNarrowPane('list')} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted/60 hover:text-foreground">
                <ArrowLeft size={18} />
              </button>
              <span className="truncate text-[15px] font-medium">{activeTabLabel}</span>
            </div>
          )}
          <ScrollArea className="min-h-0 min-w-0 flex-1 bg-content-area">
            <div className={cn("mx-auto w-full max-w-[1080px] pb-12", isNarrow ? "pm-settings-content px-4 py-4" : "px-5 py-8 sm:px-8")}>
              {renderTabContent(activeTab)}
            </div>
          </ScrollArea>
        </div>}
      </div>

      {/* 退出拦截弹窗（侧边栏导航 / X 关闭 / Cmd+W） */}
      <AlertDialog open={showNavDialog} onOpenChange={(open) => { if (!open) cancelPendingAction() }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的更改？</AlertDialogTitle>
            <AlertDialogDescription>
              当前渠道配置尚未保存，确定要离开吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={cancelPendingAction}>留在当前页</AlertDialogCancel>
            <AlertDialogAction onClick={executePendingAction}>放弃并离开</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
