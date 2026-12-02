# IPC 对等清单（自动生成）

> 生成：`bun android/parity/ipc-parity.ts`，上游：`/workspace/proma-src`，时间 2026-12-02T20:52:13.542Z

共 **385** 个 ipcMain 注册点（无法解析常量 0 个）。运行时核对：未执行（需连到设备上的内核）。

注意：「安卓状态/说明」是设计映射（annotations.json），不代表已在设备上逐项验证；设备验证结果以 VERIFICATION.md 为准。

状态说明：原样 = 上游代码原样运行；安卓覆盖 = 经 Host RPC 改由安卓原生实现；移动端无意义 = 桌面窗口类操作，在安卓上为安全空操作；降级 = 可用但能力弱于桌面（说明中写明）。

| 状态 | 数量 |
|---|---|
| 移动端无意义 | 14 |
| 原样 | 308 |
| 安卓覆盖 | 37 |
| 降级 | 26 |

| 通道 | 类型 | 安卓状态 | 运行时已注册 | 说明 | 上游位置 |
|---|---|---|---|---|---|
| `agent-island:mark-session-viewed` | handle | 移动端无意义 | — | 桌面悬浮岛；安卓以前台服务通知 + 完成通知替代 | apps/electron/src/main/ipc.ts:6111 |
| `agent:active-sessions-snapshot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2518 |
| `agent:add-worktree-repo` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4013 |
| `agent:approve-workspace-project-knowledge-maintenance` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3527 |
| `agent:ask-user:respond` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3750 |
| `agent:attach-directory` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3872 |
| `agent:attach-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3905 |
| `agent:attach-workspace-directory` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3943 |
| `agent:attach-workspace-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3963 |
| `agent:batch-import-skills-from-workspaces` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3346 |
| `agent:cancel-queued-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3608 |
| `agent:check-paths-type` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4535 |
| `agent:close-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2615 |
| `agent:close-browser-tab` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2632 |
| `agent:confirm-working-done` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2773 |
| `agent:confirm-workspace-memory-window-close` | handle | 安卓覆盖 | — | 独立窗口改为全屏面板 | apps/electron/src/main/ipc.ts:3483 |
| `agent:count-archived-sessions` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2530 |
| `agent:create-browser-tab` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2623 |
| `agent:create-project` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2893 |
| `agent:create-session` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2536 |
| `agent:create-skill-entry` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3398 |
| `agent:create-workspace` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2883 |
| `agent:delete-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4057 |
| `agent:delete-mcp` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3096 |
| `agent:delete-mcp-credential` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3245 |
| `agent:delete-session` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2710 |
| `agent:delete-skill` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3306 |
| `agent:delete-skill-entry` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3405 |
| `agent:delete-workspace` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2949 |
| `agent:detach-directory` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3890 |
| `agent:detach-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3928 |
| `agent:detach-workspace-directory` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3953 |
| `agent:detach-workspace-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3979 |
| `agent:enqueue-queued-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3601 |
| `agent:exit-plan-mode:respond` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3768 |
| `agent:fork-session` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2838 |
| `agent:generate-title` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2702 |
| `agent:get-browser-state` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2574 |
| `agent:get-capabilities` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3023 |
| `agent:get-cli-integration-statuses` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3252 |
| `agent:get-default-skill-slugs` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3330 |
| `agent:get-mcp-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3031 |
| `agent:get-other-workspace-skills` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3322 |
| `agent:get-pending-requests` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3806 |
| `agent:get-pi-reasoning-capability` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3686 |
| `agent:get-queued-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3592 |
| `agent:get-sdk-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2640 |
| `agent:get-session-path` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4030 |
| `agent:get-skills` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3281 |
| `agent:get-skills-dir` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3289 |
| `agent:get-workspace-attached-files` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3997 |
| `agent:get-workspace-directories` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3989 |
| `agent:get-workspace-files-path` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3836 |
| `agent:get-workspace-memory-summary` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3421 |
| `agent:get-worktree-repos` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4006 |
| `agent:go-back-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2603 |
| `agent:go-forward-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2607 |
| `agent:import-skill-from-workspace` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3338 |
| `agent:install-mcp-and-validate` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3149 |
| `agent:list-active-sessions` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2512 |
| `agent:list-archived-sessions` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2524 |
| `agent:list-attached-directory` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4402 |
| `agent:list-browser-tabs` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2619 |
| `agent:list-directory` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4040 |
| `agent:list-sessions` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2506 |
| `agent:list-skill-files` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3377 |
| `agent:list-workspace-auto-memory-files` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3442 |
| `agent:list-workspaces` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2868 |
| `agent:migrate-chat-to-agent` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2733 |
| `agent:minimize-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2589 |
| `agent:move-attached-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4518 |
| `agent:move-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4384 |
| `agent:move-queued-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3615 |
| `agent:move-session-to-workspace` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2825 |
| `agent:navigate-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2596 |
| `agent:open-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2567 |
| `agent:open-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4074 |
| `agent:open-file-or-folder-dialog` | handle | 安卓覆盖 | — | SAF 选择器（ACTION_OPEN_DOCUMENT(_TREE) / CREATE_DOCUMENT），可映射为真实路径时返回路径 | apps/electron/src/main/ipc.ts:3864 |
| `agent:open-folder-dialog` | handle | 安卓覆盖 | — | SAF 选择器（ACTION_OPEN_DOCUMENT(_TREE) / CREATE_DOCUMENT），可映射为真实路径时返回路径 | apps/electron/src/main/ipc.ts:3844 |
| `agent:open-folder-in-terminal` | handle | 安卓覆盖 | — | 打开内置文件浏览/终端面板，或系统文件管理器（DocumentsProvider） | apps/electron/src/main/ipc.ts:4143 |
| `agent:open-skill-folder` | handle | 安卓覆盖 | — | 打开内置文件浏览/终端面板，或系统文件管理器（DocumentsProvider） | apps/electron/src/main/ipc.ts:3297 |
| `agent:open-workspace-memory-window` | handle | 安卓覆盖 | — | 独立窗口改为全屏面板 | apps/electron/src/main/ipc.ts:3463 |
| `agent:permission:respond` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3625 |
| `agent:queue-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3577 |
| `agent:read-attached-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4418 |
| `agent:read-skill-content` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3361 |
| `agent:read-skill-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3384 |
| `agent:read-workspace-agents-md` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3428 |
| `agent:read-workspace-auto-memory-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3449 |
| `agent:refresh-mcp-connections` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3191 |
| `agent:relink-workspace-project-root` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2925 |
| `agent:reload-browser` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2611 |
| `agent:remove-worktree-repo` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4020 |
| `agent:rename-attached-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4497 |
| `agent:rename-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4362 |
| `agent:rename-skill-entry` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3412 |
| `agent:reorder-workspaces` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3013 |
| `agent:restore-workspace-project-root` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2939 |
| `agent:rewind-session` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2852 |
| `agent:save-files-to-session` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3820 |
| `agent:save-files-to-workspace` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3828 |
| `agent:save-mcp-api-key` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3236 |
| `agent:save-mcp-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3042 |
| `agent:save-mcp-oauth-client-secret` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3229 |
| `agent:search-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2809 |
| `agent:search-session-references` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2817 |
| `agent:search-workspace-files` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4572 |
| `agent:select-browser-tab` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2627 |
| `agent:send-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3534 |
| `agent:set-active-worktree` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2665 |
| `agent:set-browser-layout` | handle | 安卓覆盖 | — | 上游 browser-controller 原样运行；WebContentsView→系统 WebView 叠加层，debugger→WebView 真实 CDP（见 VERIFICATION.md 偏差 5） | apps/electron/src/main/ipc.ts:2581 |
| `agent:set-cli-integration-enabled` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3259 |
| `agent:set-mcp-enabled-and-validate` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3110 |
| `agent:set-visible-stream-session` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3555 |
| `agent:show-attached-in-folder` | handle | 安卓覆盖 | — | 打开内置文件浏览/终端面板，或系统文件管理器（DocumentsProvider） | apps/electron/src/main/ipc.ts:4482 |
| `agent:show-in-folder` | handle | 安卓覆盖 | — | 打开内置文件浏览/终端面板，或系统文件管理器（DocumentsProvider） | apps/electron/src/main/ipc.ts:4126 |
| `agent:start-mcp-oauth` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3222 |
| `agent:start-workspace-memory-watch` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3492 |
| `agent:stop` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3566 |
| `agent:stop-workspace-memory-watch` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3519 |
| `agent:submit-or-enqueue-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3585 |
| `agent:test-mcp-server` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3268 |
| `agent:toggle-archive` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2788 |
| `agent:toggle-pin` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2741 |
| `agent:toggle-skill` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3314 |
| `agent:toggle-star` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2762 |
| `agent:update-session-codex-fast-mode` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3670 |
| `agent:update-session-model` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2656 |
| `agent:update-session-permission-mode` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3642 |
| `agent:update-session-reasoning-level` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3696 |
| `agent:update-skill-from-source` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3354 |
| `agent:update-title` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2648 |
| `agent:update-workspace` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2917 |
| `agent:workspace-memory-window-ready` | handle | 安卓覆盖 | — | 独立窗口改为全屏面板 | apps/electron/src/main/ipc.ts:3474 |
| `agent:write-clipboard-preview` | handle | 安卓覆盖 | — | 图片写入剪贴板经 FileProvider content URI | apps/electron/src/main/ipc.ts:4089 |
| `agent:write-skill-content` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3368 |
| `agent:write-skill-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3391 |
| `agent:write-workspace-agents-md` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3435 |
| `agent:write-workspace-auto-memory-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3456 |
| `app-icon:set` | handle | 移动端无意义 | — | 无 Dock/应用图标切换；安卓通知角标由通知渠道自动处理 | apps/electron/src/main/ipc.ts:2386 |
| `automation:create` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6046 |
| `automation:delete` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6078 |
| `automation:list` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6041 |
| `automation:run-now` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6099 |
| `automation:toggle` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6088 |
| `automation:update` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6061 |
| `channel:codex-oauth-cancel` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1829 |
| `channel:codex-oauth-login` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1799 |
| `channel:create` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1733 |
| `channel:decrypt-key` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1757 |
| `channel:delete` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1749 |
| `channel:fetch-models` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1781 |
| `channel:get-plan-quota` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1789 |
| `channel:github-copilot-oauth-cancel` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1859 |
| `channel:github-copilot-oauth-login` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1838 |
| `channel:list` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1725 |
| `channel:test` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1765 |
| `channel:test-direct` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1773 |
| `channel:update` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1741 |
| `channel:xai-oauth-cancel` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1888 |
| `channel:xai-oauth-login` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1868 |
| `chat-tool:create-custom` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3732 |
| `chat-tool:delete-custom` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3740 |
| `chat-tool:get-all-tools` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3716 |
| `chat-tool:update-state` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:3724 |
| `chat:create-conversation` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1906 |
| `chat:delete-attachment` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2157 |
| `chat:delete-conversation` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1954 |
| `chat:delete-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2029 |
| `chat:extract-attachment-text` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2173 |
| `chat:generate-title` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2062 |
| `chat:get-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1914 |
| `chat:get-messages-around` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1930 |
| `chat:get-recent-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1922 |
| `chat:list-conversations` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1898 |
| `chat:open-file-dialog` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2165 |
| `chat:read-attachment` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2080 |
| `chat:save-attachment` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2072 |
| `chat:save-image-as` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2088 |
| `chat:save-resource-file-as` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2117 |
| `chat:search-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1996 |
| `chat:search-session-messages` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2004 |
| `chat:send-message` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2013 |
| `chat:stop-generation` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2021 |
| `chat:toggle-archive` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1979 |
| `chat:toggle-pin` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1962 |
| `chat:truncate-messages-from` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2037 |
| `chat:update-context-dividers` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2054 |
| `chat:update-conversation-model` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1946 |
| `chat:update-title` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1938 |
| `clipboard:write-text` | handle | 安卓覆盖 | — | Host RPC → ClipboardManager | apps/electron/src/main/ipc.ts:1640 |
| `dingtalk:get-bot-decrypted-secret` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5214 |
| `dingtalk:get-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5120 |
| `dingtalk:get-decrypted-secret` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5128 |
| `dingtalk:get-multi-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5180 |
| `dingtalk:get-multi-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5238 |
| `dingtalk:get-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5168 |
| `dingtalk:remove-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5205 |
| `dingtalk:save-bot-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5188 |
| `dingtalk:save-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5136 |
| `dingtalk:start-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5222 |
| `dingtalk:start-bridge` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5152 |
| `dingtalk:stop-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5230 |
| `dingtalk:stop-bridge` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5160 |
| `dingtalk:test-connection` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5144 |
| `dock-badge:set-count` | handle | 移动端无意义 | — | 无 Dock/应用图标切换；安卓通知角标由通知渠道自动处理 | apps/electron/src/main/ipc.ts:2415 |
| `environment:check` | handle | 原样 | — | 检测内置前缀中的工具链 | apps/electron/src/main/ipc.ts:2425 |
| `feishu:get-bot-decrypted-secret` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4970 |
| `feishu:get-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4872 |
| `feishu:get-decrypted-secret` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4880 |
| `feishu:get-multi-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4935 |
| `feishu:get-multi-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4994 |
| `feishu:get-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4923 |
| `feishu:list-bindings` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5010 |
| `feishu:register-app-cancel` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5109 |
| `feishu:register-app-start` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5048 |
| `feishu:remove-binding` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5027 |
| `feishu:remove-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4961 |
| `feishu:report-presence` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5036 |
| `feishu:save-bot-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4943 |
| `feishu:save-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4888 |
| `feishu:start-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4978 |
| `feishu:start-bridge` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4907 |
| `feishu:stop-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4986 |
| `feishu:stop-bridge` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4915 |
| `feishu:test-connection` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5002 |
| `feishu:update-binding` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5018 |
| `file:exists-batch` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4201 |
| `file:office-to-html` | handle | 原样 | — | 上游纯 JS 实现原样运行（mammoth/xlsx 等）；PDF 用 WebView 内置 pdf.js 预览 | apps/electron/src/main/ipc.ts:4327 |
| `file:prepare-pdf-preview` | handle | 原样 | — | 上游纯 JS 实现原样运行（mammoth/xlsx 等）；PDF 用 WebView 内置 pdf.js 预览 | apps/electron/src/main/ipc.ts:4314 |
| `file:read-binary-base64` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4339 |
| `file:resolve-and-read` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4189 |
| `file:resolve-html-preview-path` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4291 |
| `file:resolve-markdown-media` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4255 |
| `file:resolve-path` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4272 |
| `file:write-text` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4235 |
| `git:get-diff-contents` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1551 |
| `git:get-file-diff` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1506 |
| `git:get-repo-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1461 |
| `git:get-unstaged-changes` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1474 |
| `git:get-untracked-content` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1521 |
| `git:get-worktree-changes` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1575 |
| `git:invalidate-diff-cache` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1493 |
| `git:list-worktrees` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1566 |
| `git:revert-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:1536 |
| `github-release:get-by-tag` | handle | 原样 | — | 上游代码原样运行（网络请求） | apps/electron/src/main/ipc.ts:4860 |
| `github-release:get-latest` | handle | 原样 | — | 上游代码原样运行（网络请求） | apps/electron/src/main/ipc.ts:4844 |
| `github-release:list` | handle | 原样 | — | 上游代码原样运行（网络请求） | apps/electron/src/main/ipc.ts:4852 |
| `installer:cancel` | handle | 降级 | — | 桌面安装包下载/启动不适用；安卓更新走 APK 下载 + 系统安装器 | apps/electron/src/main/ipc.ts:2463 |
| `installer:download` | handle | 降级 | — | 桌面安装包下载/启动不适用；安卓更新走 APK 下载 + 系统安装器 | apps/electron/src/main/ipc.ts:2446 |
| `installer:launch` | handle | 降级 | — | 桌面安装包下载/启动不适用；安卓更新走 APK 下载 + 系统安装器 | apps/electron/src/main/ipc.ts:2470 |
| `installer:manifest` | handle | 降级 | — | 桌面安装包下载/启动不适用；安卓更新走 APK 下载 + 系统安装器 | apps/electron/src/main/ipc.ts:2439 |
| `migration:open-data-folder` | handle | 安卓覆盖 | — | 打开 DocumentsProvider 中的数据目录 | apps/electron/src/main/ipc.ts:5662 |
| `planning:acknowledge-reminder` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5859 |
| `planning:connect-native-connection` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5894 |
| `planning:create-calendar-event` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5809 |
| `planning:create-group` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5843 |
| `planning:create-todo` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5743 |
| `planning:delete-calendar-event` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5826 |
| `planning:delete-group` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5851 |
| `planning:delete-todo` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5800 |
| `planning:disconnect-native-connection` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5904 |
| `planning:get-native-sync-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5870 |
| `planning:list-active-reminders` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5858 |
| `planning:list-calendar-events` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5808 |
| `planning:list-groups` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5839 |
| `planning:list-native-connection-targets` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5886 |
| `planning:list-native-connections` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5890 |
| `planning:list-native-sync-conflicts` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5910 |
| `planning:list-native-sync-targets` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5882 |
| `planning:list-sync-profiles` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5917 |
| `planning:list-tags` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5856 |
| `planning:list-todos` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5742 |
| `planning:open-native-sync-privacy-settings` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5875 |
| `planning:request-native-sync-access` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5871 |
| `planning:resolve-native-sync-conflict` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5911 |
| `planning:save-sync-profile` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5918 |
| `planning:snooze-reminder` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5863 |
| `planning:start-todo-agent` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5754 |
| `planning:update-calendar-event` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5816 |
| `planning:update-group` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5847 |
| `planning:update-todo` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5789 |
| `preview:get-detached-data` | handle | 安卓覆盖 | — | 独立预览窗口改为全屏预览页 | apps/electron/src/main/ipc.ts:1604 |
| `preview:open-detached` | handle | 安卓覆盖 | — | 独立预览窗口改为全屏预览页 | apps/electron/src/main/ipc.ts:1590 |
| `proxy:detect-system` | handle | 安卓覆盖 | — | Host RPC 读取系统 HTTP 代理（ConnectivityManager.getDefaultProxy） | apps/electron/src/main/ipc.ts:2496 |
| `proxy:get-settings` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2480 |
| `proxy:update-settings` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2488 |
| `quick-task:get-global-shortcut-registration-status` | handle | 移动端无意义 | — | 无全局快捷键；以快捷设置磁贴与 App Shortcuts 替代 | apps/electron/src/main/ipc.ts:5487 |
| `quick-task:hide` | handle | 安卓覆盖 | — | 快捷任务由磁贴/分享/App Shortcut 进入主界面提交 | apps/electron/src/main/ipc.ts:5469 |
| `quick-task:reregister-global-shortcuts` | handle | 移动端无意义 | — | 无全局快捷键；以快捷设置磁贴与 App Shortcuts 替代 | apps/electron/src/main/ipc.ts:5478 |
| `quick-task:submit` | handle | 安卓覆盖 | — | 快捷任务由磁贴/分享/App Shortcut 进入主界面提交 | apps/electron/src/main/ipc.ts:5447 |
| `runtime:get-status` | handle | 原样 | — | Bun/Node/Git 检测改为内置前缀中的 node/git（bootstrap） | apps/electron/src/main/ipc.ts:1445 |
| `runtime:reinit` | handle | 原样 | — | Bun/Node/Git 检测改为内置前缀中的 node/git（bootstrap） | apps/electron/src/main/ipc.ts:1453 |
| `scratch-pad:choose-export-path` | handle | 安卓覆盖 | — | SAF 选择器（ACTION_OPEN_DOCUMENT(_TREE) / CREATE_DOCUMENT），可映射为真实路径时返回路径 | apps/electron/src/main/ipc.ts:2346 |
| `scratch-pad:copy-image` | handle | 安卓覆盖 | — | 图片写入剪贴板经 FileProvider content URI | apps/electron/src/main/ipc.ts:2364 |
| `scratch-pad:export` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2322 |
| `scratch-pad:load` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2278 |
| `scratch-pad:save` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2293 |
| `scratch-pad:save-sync` | on | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2308 |
| `screenshot:capture` | handle | 降级 | — | 桌面区域截图不适用；安卓用系统截图后经分享/附件导入 | apps/electron/src/main/ipc.ts:1614 |
| `settings:get` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2201 |
| `settings:get-system-theme` | handle | 安卓覆盖 | — | nativeTheme ← Host RPC（Configuration.uiMode），系统切换深浅色时推送 | apps/electron/src/main/ipc.ts:2259 |
| `settings:update` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2209 |
| `settings:update-sync` | on | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2240 |
| `shell:get-default-app-for-file` | handle | 安卓覆盖 | — | FileProvider + ACTION_VIEW / 文件管理器（DocumentsProvider 暴露 home） | apps/electron/src/main/ipc.ts:1700 |
| `shell:open-external` | handle | 安卓覆盖 | — | Host RPC → Intent.ACTION_VIEW（Custom Tabs/系统浏览器） | apps/electron/src/main/ipc.ts:1623 |
| `shell:scan-editors` | handle | 移动端无意义 | — | 无桌面编辑器；返回空列表，界面隐藏“用编辑器打开” | apps/electron/src/main/ipc.ts:1678 |
| `shell:show-item-in-folder` | handle | 安卓覆盖 | — | FileProvider + ACTION_VIEW / 文件管理器（DocumentsProvider 暴露 home） | apps/electron/src/main/ipc.ts:4171 |
| `shell:system-open-file` | handle | 安卓覆盖 | — | FileProvider + ACTION_VIEW / 文件管理器（DocumentsProvider 暴露 home） | apps/electron/src/main/ipc.ts:1651 |
| `slack:get-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5247 |
| `slack:get-manifest` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5280 |
| `slack:get-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5312 |
| `slack:remove-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5271 |
| `slack:save-bot-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5255 |
| `slack:start-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5296 |
| `slack:stop-bot` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5304 |
| `slack:test-connection` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5288 |
| `storage:cleanup` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5409 |
| `storage:cleanup-temp` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5413 |
| `storage:get-stats` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5405 |
| `system-prompt:create` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4802 |
| `system-prompt:delete` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4818 |
| `system-prompt:get-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4794 |
| `system-prompt:set-default` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4834 |
| `system-prompt:update` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4810 |
| `system-prompt:update-append-setting` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:4826 |
| `terminal:ack-output` | on | 原样 | — | node-pty 交叉编译为 libnodepty.so；子进程经 termux-exec/linker64 启动（W^X 合规） | apps/electron/src/main/ipc.ts:1435 |
| `terminal:create` | handle | 原样 | — | node-pty 交叉编译为 libnodepty.so；子进程经 termux-exec/linker64 启动（W^X 合规） | apps/electron/src/main/ipc.ts:1412 |
| `terminal:input` | handle | 原样 | — | node-pty 交叉编译为 libnodepty.so；子进程经 termux-exec/linker64 启动（W^X 合规） | apps/electron/src/main/ipc.ts:1419 |
| `terminal:kill` | handle | 原样 | — | node-pty 交叉编译为 libnodepty.so；子进程经 termux-exec/linker64 启动（W^X 合规） | apps/electron/src/main/ipc.ts:1427 |
| `terminal:resize` | handle | 原样 | — | node-pty 交叉编译为 libnodepty.so；子进程经 termux-exec/linker64 启动（W^X 合规） | apps/electron/src/main/ipc.ts:1423 |
| `terminal:snapshot` | handle | 原样 | — | node-pty 交叉编译为 libnodepty.so；子进程经 termux-exec/linker64 启动（W^X 合规） | apps/electron/src/main/ipc.ts:1431 |
| `updater:cancel-idle-install` | handle | 降级 | — | 侧载版不自动安装更新；可检查 GitHub Release 并跳转下载 APK | apps/electron/src/main/lib/updater/updater-ipc.ts:42 |
| `updater:check` | handle | 降级 | — | 侧载版不自动安装更新；可检查 GitHub Release 并跳转下载 APK | apps/electron/src/main/lib/updater/updater-ipc.ts:21 |
| `updater:get-status` | handle | 降级 | — | 侧载版不自动安装更新；可检查 GitHub Release 并跳转下载 APK | apps/electron/src/main/lib/updater/updater-ipc.ts:28 |
| `updater:install-when-idle` | handle | 降级 | — | 侧载版不自动安装更新；可检查 GitHub Release 并跳转下载 APK | apps/electron/src/main/lib/updater/updater-ipc.ts:35 |
| `user-profile:get` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2183 |
| `user-profile:update` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:2191 |
| `vault:authorize-candidate` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6141 |
| `vault:create-folder` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6197 |
| `vault:create-untitled-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6190 |
| `vault:create-untitled-file-in-folder` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6192 |
| `vault:delete-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6215 |
| `vault:get-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6121 |
| `vault:list-candidates` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6125 |
| `vault:list-files` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6151 |
| `vault:read-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6153 |
| `vault:rename-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6202 |
| `vault:resolve-media` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6158 |
| `vault:save-pasted-image` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6164 |
| `vault:select` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6127 |
| `vault:select-default` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6123 |
| `vault:set-user-context` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6227 |
| `vault:write-file` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:6175 |
| `voice-dictation:ack-insert-text` | on | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5607 |
| `voice-dictation:cancel` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5584 |
| `voice-dictation:check-mic-permission` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5644 |
| `voice-dictation:commit` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5619 |
| `voice-dictation:get-settings` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5497 |
| `voice-dictation:hide` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5628 |
| `voice-dictation:preview` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5598 |
| `voice-dictation:report-transcript` | on | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5565 |
| `voice-dictation:report-volume` | on | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5554 |
| `voice-dictation:request-mic-permission` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5652 |
| `voice-dictation:resize` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5636 |
| `voice-dictation:send-audio` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5546 |
| `voice-dictation:start` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5535 |
| `voice-dictation:stop` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5576 |
| `voice-dictation:test-connection` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5513 |
| `voice-dictation:toggle` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5523 |
| `voice-dictation:update-settings` | handle | 降级 | — | 桌面悬浮听写窗不适用；输入框可用系统输入法语音输入；设置读写原样 | apps/electron/src/main/ipc.ts:5505 |
| `wechat:get-config` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5323 |
| `wechat:get-status` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5363 |
| `wechat:logout` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5339 |
| `wechat:start-bridge` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5347 |
| `wechat:start-login` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5331 |
| `wechat:stop-bridge` | handle | 原样 | — | 上游主进程代码在 Node 内核中原样运行（electron 兼容层） | apps/electron/src/main/ipc.ts:5355 |
| `window:close` | handle | 移动端无意义 | — | 安卓无桌面窗口；兼容层返回固定值（已最大化/聚焦），close 走返回键逻辑 | apps/electron/src/main/ipc.ts:5688 |
| `window:is-focused` | handle | 移动端无意义 | — | 安卓无桌面窗口；兼容层返回固定值（已最大化/聚焦），close 走返回键逻辑 | apps/electron/src/main/ipc.ts:5704 |
| `window:is-maximized` | handle | 移动端无意义 | — | 安卓无桌面窗口；兼容层返回固定值（已最大化/聚焦），close 走返回键逻辑 | apps/electron/src/main/ipc.ts:5696 |
| `window:maximize` | handle | 移动端无意义 | — | 安卓无桌面窗口；兼容层返回固定值（已最大化/聚焦），close 走返回键逻辑 | apps/electron/src/main/ipc.ts:5678 |
| `window:minimize` | handle | 移动端无意义 | — | 安卓无桌面窗口；兼容层返回固定值（已最大化/聚焦），close 走返回键逻辑 | apps/electron/src/main/ipc.ts:5670 |
| `windows-agent-island:mouse-enter` | on | 移动端无意义 | — | 桌面悬浮岛；安卓以前台服务通知 + 完成通知替代 | apps/electron/src/main/ipc.ts:6269 |
| `windows-agent-island:mouse-leave` | on | 移动端无意义 | — | 桌面悬浮岛；安卓以前台服务通知 + 完成通知替代 | apps/electron/src/main/ipc.ts:6272 |
| `windows-agent-island:open-session` | handle | 移动端无意义 | — | 桌面悬浮岛；安卓以前台服务通知 + 完成通知替代 | apps/electron/src/main/ipc.ts:6251 |
