# Proma Android 移植进度（续做用）

> 最后更新：见 git log。每完成一个可验证的步骤就更新这里并提交。

## 架构（已落地）
- 包名 `ai.proma.android`，minSdk 29，**targetSdk 34**（W^X 合规方案，见 VERIFICATION.md「偏差记录」）。
- Node 24.22.3（Termux nodejs-lts，前缀等长改写）作为 `jniLibs/<abi>/libnode.so`，从 nativeLibraryDir 执行。
- 工具前缀 `/data/data/ai.proma.android/usr`（bootstrap-<arch>.zip，Termux 84 个包，前缀 `/data/data/com.termux/files`→`/data/data/ai.proma.android` 等长替换），
  其中程序通过 termux-exec linker 变体（`LD_PRELOAD=libtermux-exec-linker-ld-preload.so`，`TERMUX_EXEC__SYSTEM_LINKER_EXEC__MODE=force`）以 `/system/bin/linker64` 启动。
- Proma 内核 = `apps/server` 的 `--android` 构建（electron 兼容层 + 网关），打包为 `proma-core.zip`（含 pi-* 等 124 个外部依赖）。
- 界面 = `apps/mobile` 的 Vite 构建（WebView 加载 `http://127.0.0.1:<持久端口>/`，令牌经 `window.PromaAndroid.getConnection()` 注入）。
- Kotlin 宿主：`apps/android`（安装器、NodeCore、CoreService 前台服务、Host RPC 抽象套接字 + UID 校验、系统能力、日历、闹钟、DocumentsProvider、磁贴、分享）。

## 构建步骤
1. `bash`: `python3 android/prefix/build_prefix.py aarch64|x86_64 /workspace/proma-android-work/termux`（下载 Termux 包，生成 bootstrap zip）
2. node-pty 交叉编译：见 VERIFICATION.md 附录（产物 `/workspace/proma-android-work/nodepty/<arch>/pty.node`）
3. `cd apps/server && bun run scripts/build.ts --android --skip-cli`
4. `node android/scripts/package-core.mjs`（生成 assets 与 jniLibs）
5. `cd apps/android && source /workspace/tools/env.sh && ./gradlew assembleX64Debug assembleArm64Release`

## 模拟器
- 本机嵌套 KVM 创建 vCPU 失败（dmesg: kvm_spurious_fault），只能用 TCG 软件模拟：
  `ANDROID_I_WANT_MY_TCG=yes emulator -avd proma35 -no-window -accel off -gpu swiftshader_indirect ...`（慢，但能启动）。

## 状态
- [x] M0 bootstrap 前缀（两个 ABI）
- [x] M0 node-pty 交叉编译（未上机验证）
- [x] M0 安卓宿主可编译，x86_64 debug APK 120MB
- [ ] M0 模拟器上：安装 → 解压 → Node 启动 → 界面加载 → bash/git 经 linker64 运行 → 终端
- [ ] M1 Chat 端到端（mock 模型服务）
- [ ] M2 Agent 端到端（mock）
- [ ] M3 手机/平板布局、深色模式
- [ ] M4 终端（xterm.js+node-pty）、Agent 浏览器（WebView 自动化）
- [ ] M5 日历/提醒/定时任务/远程桥
- [ ] M6 Ubuntu proot、Office、SAF/Obsidian
- [ ] M7 打磨、release 签名、VERIFICATION.md

## 2026-12-03 04:37 (UTC+8) 续做位置
- 已完成：移动壳路由修复（useOpenSession/useCreateSession）；apps/mobile/tsconfig.json 类型检查通过（仅上游 model-logo.ts 一处既有错误）；
  IPC 对等脚本 android/parity/ipc-parity.ts（385 通道全解析，annotations.json 待填写）；/api/debug/ipc-channels；
  Agent 浏览器 Node 侧 apps/server/src/android/browser-view.ts（WebContentsView→系统 WebView，debugger→WebView 真实 CDP）。
- 模拟器 TCG 已启动（约 15 分钟），旧版 x64 APK（不含浏览器改动）已 adb install 成功，尚未启动验证。
- 下一步：Kotlin BrowserManager/BrowserHandlers（方法与事件见 browser-view.ts 头注释）→ 重建 → 安装 → device-verify.mjs → VERIFICATION.md。

## 2026-12-03 05:06 (UTC+8)
- 设备首跑：解压 bootstrap 17 分钟后失败 `Stream closed`（RuntimeInstaller.extractTermuxZip:120/180），staging 被清空。
- 已提交：Kotlin BrowserManager（未上机）、wake-scheduler 闹钟唤醒、VERIFICATION.md、IPC 标注、x64 debug + arm64 release APK。
- 现在：修复解压 + JVM 单测（真实 bootstrap zip）+ 提速/可续传；模拟器多线程 TCG、关动画、禁用重型系统应用、解压后快照。

## 2026-12-03 05:56 (UTC+8)
- ZipExtractor 重写 + 6 个 JVM 单测全部通过（真实 bootstrap：符号链接、可执行位、中断续传、版本切换、空间不足、路径穿越、SYMLINKS 回归）。
- 模拟器换成 proma30（android-30 google_apis x86_64，多线程 TCG `-qemu -accel tcg,thread=multi`，6 核 6GB），冷启动约 22 分钟；设备名 emulator-5556。
- 下一步：调优设备（关动画、禁用重型应用）→ 安装 → 启动解压 → 快照 → device-verify m0 m1。

## 2026-12-03 07:20 (UTC+8)
- 设备 proma30（emulator-5554，单线程 TCG）首跑成功：解压 bootstrap 143 s、core 330 s，内核就绪 212 s；快照 `unpacked` 已保存。
- device-verify m0 m1：health/401/WS 令牌/工作区/建会话/渠道创建 + Keystore 解密 ✅；终端 7 项 ❌（终端运行时启动超时）。
- 根因 1：node-pty 的 pty.node → nativeLibraryDir/libnodepty.so 符号链接，require realpath 后按 .js 解析 → 已修（android/native-addon.ts 注册 .so 扩展）。
- 根因 2：TCG 下终端运行时就绪 16–23 s > 10 s 超时；Git 检测 which 5 s 超时 → 已修（timeout-scale.ts，PROMA_TIMEOUT_SCALE 真机2/模拟器8）。
- 手动设备验证（加钩子后）：bash 经 linker64、git 2.56.1、rg 16.0.0、node v24.22.3、npm 12.2.3、xterm 输出 PROMA_42 + 中文 ✅。
- device-verify.mjs 补上终端输出 ack 流控（否则只收到第一块）。
- 进行中：重建 server/core/x64 APK（日志 proma-android-logs/gradle.log），之后 SKIP_INSTALL=0 重跑 device-run.sh。
- 下一步：device-verify 增加 M1 chat:create-conversation/send-message（等 chat:stream:complete）与 M2 agent:send-message（[[bash:…]] 工具调用）用例。

## 2026-12-03 07:45 (UTC+8)
- run2（新 core）：M1 Chat 全链路 ✅（mock）；M2 Agent Write/Read ✅；终端与 Agent Bash ❌ `execute_no_trans` 拒绝。
- 更正：先前 run-as 手测在 runas_app 域，不代表应用域。
- 根因：termux-exec 需要 TERMUX_APP__LEGACY_DATA_DIR → 已加到 CoreEnv（提交后台构建 + run3 进行中，日志 device-run3.log）。
- 内核包已剔除桌面平台原生预编译产物；宿主渲染布局脚本 android/test/host-layout.mjs（宿主内核 :28900）；发现引导页 360 宽裁切。

## 2026-12-03 07:50 (UTC+8)
- run3（LEGACY_DATA_DIR 修复后）：device-verify m0 m1 m2 共 25 项，24 ✅，仅 curl https ❌（无输出，待查）。
- 终端（node-pty+bash 经 linker64）、node/git/rg/npm/npx、中文输出、Chat 全链路、Agent Bash/Write/Read 工具 + 持久化全部在应用域通过（mock 模型）。
- 引导教程页窄屏修复（apps/electron OnboardingView，md 以上不变）；需重建 core 才进 APK。
- 下一步：查 curl；界面设备截图（M0-run3/*.png 待看）；M4 终端 UI/Agent 浏览器；ipc-parity --runtime；M3 主界面截图；M5–M7。

## 2026-12-03 08:00 (UTC+8)
- 设备界面白屏根因（经 WebView CDP 抓取，android/test/device-cdp.mjs）：模拟器系统 WebView 为 Chromium 83，`Intl.Segmenter is not a constructor` → React 未挂载。
  已修：vite target chrome83 + core-js 运行时补丁 + Intl.Segmenter 兼容实现（字素切分与原生一致）+ 宿主 WebView<83 时给更新指引。run4（含此修复）正在设备上跑，日志 device-run4.log。
- 服务器 bundle 把桌面 index.ts 经 ipc.ts 的 import('./index') 打了进来 → 首次调用触发桌面 bootstrap → 重复注册 IPC → 降级模式（宿主内核已复现）。已修（build.ts 重定向），重建进行中（rebuild.log）。
- 设置页窄屏两级导航（列表→详情）已改，待重建后复查；宿主渲染主界面序列 android/test/host-layout.mjs + host-seed.mjs（截图 M3-host-rendered/）。
- device-verify 新增 m2p：计划模式拦截写操作、ExitPlanMode 拒绝/批准、AskUserQuestion 答案回传（mock 新增 [[tool:名|JSON]]）。未在设备上运行。
- 下一步：等 rebuild → device-run SUITES="m0 m1 m2 m2p" → device-cdp 截主界面（ui-screens.mjs 序列）→ M4 → arm64 release。

## 2026-12-03 08:30 (UTC+8) —— 换机前存档（恢复步骤）
### 最新结果
- run3（07:46）：device-verify m0 m1 m2 共 25 项 24 ✅（终端/bash/git/rg/npm/中文、Chat 全链路、Agent Bash/Write/Read）；curl https ❌ 未查。
- 设备界面：此前白屏（WebView 83 缺 Intl.Segmenter），修复已进 x64 APK（08:07 构建），**尚未在设备上确认渲染**。
- run5 中断于 AOT 编译后（换机）；m2p 审批流用例与 device-ui.mjs 设备主界面截图**从未在设备上跑过**。
- 宿主渲染布局：M3-host-rendered/ 修复后复查通过（设置两级导航、平板底部导航、面板全高、标题去重、Agent 工具卡片）。
### 已保存（换机不丢）
- 代码：本仓库（已全部提交）。APK：/workspace/proma-android-apks/（x64 debug 08:07 含全部修复；arm64 release 04:58 为**旧版**，需重建）。
- AVD 配置：/workspace/proma-android-avd-config/（proma30：android-30 google_apis x86_64，1080x2340，440dpi，6 GB/4 核配置；实际以 `-memory 4096 -cores 2` 启动）。
- 截图：/workspace/proma-android-shots/；日志：/workspace/proma-android-logs/；构建中间件：/workspace/proma-android-work/（termux 包、nodepty/<arch>/pty.node、core-stage）。
- release 签名：build.gradle 读取 signing 属性文件，当前未配置 → release 用 debug 签名。~/.android/debug.keystore 不存在于本机（未复制）；新机 debug 密钥会变，**升级安装需先卸载**。
### 新机恢复步骤
1. SDK/JDK/NDK 在 /workspace/tools（env：`source /workspace/tools/env.sh`；adb：/workspace/tools/android-sdk/platform-tools/adb；emulator：/workspace/tools/android-sdk/emulator/emulator）。若 /workspace/tools 丢失：装 JDK17、cmdline-tools、`sdkmanager "platforms;android-35" "build-tools;35.0.0" "ndk;28.2.13676358" "emulator" "platform-tools" "system-images;android-30;google_apis;x86_64"`。
2. 重建 AVD：`mkdir -p ~/.android/avd && cp -r /workspace/proma-android-avd-config/proma30.ini ~/.android/avd/ && avdmanager create avd -n proma30 -k "system-images;android-30;google_apis;x86_64" -d pixel_6`，再用 avd-config/proma30/config.ini 覆盖 ~/.android/avd/proma30.avd/config.ini（ini 里的 path 需指向新机 ~/.android/avd/proma30.avd）。
3. 启动：KVM 可用时 `emulator -avd proma30 -no-window -no-audio -gpu swiftshader_indirect -memory 4096 -cores 4 -accel on`；否则 `ANDROID_I_WANT_MY_TCG=yes … -accel off -cores 2`。注意宿主内存：qemu 曾因与 Chrome+gradle 并行被 OOM 杀死。
4. mock 模型：`nohup node android/test/mock-llm.mjs 18080 > /workspace/proma-android-logs/mock-llm.log &`（模拟器内经 10.0.2.2:18080）。
5. 构建：`bash android/scripts/rebuild-x64.sh`（server → package-core → gradle；`GRADLE_TASKS=assembleArm64Release` 出 arm64）。依赖 /workspace/proma-android-work（若丢失：按“构建步骤”1–2 重做 bootstrap 与 node-pty）。apps/android/app/build 会被清空，产物先拷到 /workspace/proma-android-apks/。
6. 设备验证：`SHOT_DIR=M0-run6 SUITES="m0 m1 m2 m2p" bash android/test/device-run.sh`（首启解压约 5 分钟 TCG）；然后 `node android/test/device-ui.mjs`（设备 WebView 渲染截图 → proma-android-shots/device-ui/）——这是向用户证明界面可用的关键证据。
7. 宿主渲染布局：起宿主内核（core-stage/server.cjs，HOME=/workspace/proma-android-work/hostcore-home PROMA_PORT=28900 PROMA_TOKEN=host-layout-token-0123456789abcdef PROMA_DISABLE_TERMINAL=1）→ `node android/test/host-seed.mjs` → 把输出 ids 写 /tmp/host-seed.json → `node android/test/host-layout.mjs`。
### 待做
device-ui 截图确认 → curl https → m2p → M4（终端 UI、Agent 浏览器）→ ipc-parity --runtime → arm64 release 重建 → M5–M7；VERIFICATION.md 同步。

## 2026-12-03 09:30 (UTC+8) —— 用户要求停止模拟器测试（只做宿主侧检查）
- run5（08:36 内核就绪，界面首次在设备上渲染出引导页 → `proma-android-shots/M0-run5/12-ui-loaded.png`）：m0/m1/m2 + m2p 前 3 项共 30 项 28 ✅；
  ❌ curl https（无输出，疑 TCG 下 25 s 超时，未定论）；❌ m2p「计划模式拦截写」= **测试脚本错误**：上游渲染进程每次 send 都带 `permissionModeOverride`，
  仅调 `agent:update-session-permission-mode` 时上游同样不拦截（agent-orchestrator.ts:1154），需在 device-verify 的 sendA 里加 `permissionModeOverride:'plan'`。
- 模拟器已按用户要求关闭；之后不再做设备验证。
- 本轮新增（**未编译、未测试**）：
  - Kotlin `system/PlanningSyncHandlers.kt`（Host RPC `planning.native`，CalendarContract 实现 EventKit 7 命令 + 变更订阅），已在 PromaApplication 注册。
  - 内核 `apps/server/src/android/planning-native-sync-service.ts`（替换上游同名模块，build.ts 已加别名）。
  - 渲染 `PlanningNativeSyncControl.tsx`：安卓显示日历同步（提醒事项隐藏）；`lib/platform.ts` 新增 detectIsAndroidLocal/detectIsTouchPrimary。
  - `SystemHandlers.openExternal`：x-apple.systempreferences / ms-settings → 应用设置页；无应用时给明确错误。
### 待做（按序）
1. 修 device-verify m2p（permissionModeOverride）。2. gradle 编译 + JVM 单测 + server 构建 + tsc 检查本轮改动。
3. DNS：宿主按系统 DNS 生成 $PREFIX/etc/resolv.conf（并在 proma-ubuntu run 时同步进 rootfs）；curl 加 --max-time。
4. M4：终端触屏快捷键栏（Esc/Tab/Ctrl/Alt/方向/|~/-，用 detectIsTouchPrimary）；WebView 调试开关与说明。
5. M6：设置页「本机（安卓）」tab（Ubuntu 安装/删除/镜像（含清华镜像）、OfficeCLI 经 Ubuntu 运行的包装脚本、所有文件访问、电池优化、精确闹钟）；proma-ubuntu 加 officecli-install、同路径挂载。
6. M7：生成 release keystore（放 /workspace/proma-android-signing/，非 build 目录名）、次用户检测、隐藏安卓本地模式下的「☁」悬浮按钮与“退出登录”。
7. 打包 arm64 release + x64 到 /workspace/proma-android-apks/（日期命名）；更新 VERIFICATION.md（标注新工作未上机）。

## 2026-12-02 17:00 (UTC-8) 续做（无模拟器，只做宿主侧检查）
- 已完成：m2p 每次发送带 permissionModeOverride；Kotlin 编译 + 6 个 JVM 单测通过；server 构建通过；mobile tsc 仅上游 1 处既有错误。
- 新增（待编译）：core/NetworkConfig.kt（系统 DNS→resolv.conf + 223.5.5.5/119.29.29.29/1.1.1.1/8.8.8.8 兜底，~/.curlrc 超时）；
  system/AndroidSettingsHandlers.kt（WebView 调试开关、电池/精确闹钟/通知/所有文件、诊断日志导出）；MainActivity 次用户提示；
  proma-ubuntu 重写（镜像 official/tuna/ustc、exec、officecli-install、status --json、DNS 同步、curl 超时）；OfficeCLI 包装脚本；
  apps/server/src/android/android-settings.ts（android:* IPC）。
- 待做：设置页「本机（安卓）」tab UI；终端快捷键栏；去掉 ☁ 按钮；release 签名；打包；VERIFICATION.md；docs/PHONE-TEST.md。
- 17:20 (UTC-8)：全部待做项完成并打包：终端快捷键栏、「本机（安卓）」设置页、隐藏 ☁、release 密钥（/workspace/proma-android-signing）、
  APK 见 /workspace/proma-android-apks/*-20261203-0913.apk（旧包在 old/）、VERIFICATION.md 收尾、docs/PHONE-TEST.md。所有新功能未上机。

## 2026-12-03 10:10 (UTC+8) 手机界面 v2（用户录屏反馈）
- 已提交：触屏隐藏快捷键（键帽/占位符/Tips/快捷键地图/快捷键管理）；手机隐藏桌面标签栏，顶栏「⋯」底部菜单；侧栏永不折叠；
  设置手机列表（标题+分组、返回键回列表、安卓隐藏语音输入、安卓关于/更新查 GitHub Releases、远程连接顶部平台选项卡、子页窄屏通用修正）；
  宿主上报安全区/输入法（MainActivity getInsets + __promaSetInsets）；系统栏跟随主题；软键盘回车换行；并排模式竖屏分段切换；
  会话页：占位符一行、去重复面板按钮、隐藏迷你地图、回到底部右下、执行过程换行、模型按钮截断。
- 截图工具：android/test/mobile-shots.mjs（+ mobile-scenes.mjs / settings-scenes.mjs），宿主内核 :28900，web 构建输出到 core-stage/web。
- 已完成：手机版新手引导（8 步真机截图+高亮，深浅主题，构建别名替换桌面版）；自查截图见 /workspace/proma-android-shots/mobile-ui-v2/after/；
  工作区面板全屏页修复（与原生弹层 pm-sheet 类名冲突）；设置分组标题窄屏换行。
- 已合并 fix/background-keepalive（8c7651ef）：看门狗+强制打断、内核重启中断标记、前台服务通知「停止任务」、白名单/自启动引导、恢复时自动重连、网络切换快速失败。
- 发布 0.19.58-android.2（versionCode 2）：签名密钥与 android.1 相同（证书 SHA-256 c984ec9a…4de3），可覆盖安装。

## 2026-12-03 10:35 (UTC+8) 发布 v0.19.58-android.2
- 版本号 versionCode=2 / versionName=0.19.58-android.2；package-core 哈希已更新；mock-llm.mjs 去掉合并后重复的 lastUserText。
- 签名 arm64 release APK：/workspace/proma-android-apks/proma-android-arm64-v0.19.58-android.2-20261203-1024.apk
  SHA-256 b8f2cdd553773d5e3d0a8022d66ff8626326b3db0922a84b26200e6d62b70884
- 预发布：v0.19.58-android.2（推送 github main 后创建）。

## 2026-12-03 11:10 (UTC+8) 手机界面 v3 / 发布 v0.19.58-android.3
- 手机（宽 <768）：Gemini 式侧滑抽屉（apps/mobile/src/shell/MobileDrawer.tsx，跟手、左边缘 20px / ☰ 拖动、遮罩、返回键）；去掉列表页与底部导航，计划/技能/设置从抽屉进入；平板保留常驻侧栏 + 底部导航。
- 会话页全宽（12px 留白、无头像缩进、用户消息右对齐气泡、代码/表格内部滚动）；会话标题行即顶栏（☰ / ⋯ 浮于两端），置顶/并排移入 ⋯。
- 浮动菜单/Popover 在触屏窄屏改为底部弹层；返回键关闭。
- suggest_agent_mode 等内部工具调用被模型写成文本时剥离（renderer/lib/leaked-tool-text.ts），改用上游「切换到 Agent 模式」横幅。
- 截图：/workspace/proma-android-shots/mobile-ui-v3/；场景 android/test/v3-scenes.mjs（onboard core :28901 + seed-v3.mjs）。
- 未做：新手引导步骤/截图尚未按抽屉导航更新。

## 2026-12-03 11:25 (UTC+8) 手机界面 v4 / 发布 v0.19.58-android.4
- 新手引导文案与配图按抽屉导航重拍（去掉底部导航/列表页）；步骤覆盖 ☰ 抽屉手势、侧栏内计划/技能、⋯ 菜单、全宽会话、Agent/Chat、工作区/文件、子会话、定时任务、技能与记忆。
- 表格单元格 nowrap + keep-all，在表格内部横向滚动，360px 不再一字一行。
- 窄屏下 Todo/日程/Obsidian/定时任务/MCP/Skills 打开全屏页（MCP/Skills 仅 Agent 模式可见），抽屉随视图切换收起。
- 欢迎页/空会话使用与会话页相同的顶栏（☰ 标题 ⋯），不再把按钮浮在问候语上。
- 截图假状态栏改用主题背景，浅色不再发粉。setSystemBars 仍同步真实背景色。
- 修复 `**Node.js**、**npm**` 被 markdown-emphasis 误处理成字面星号（相邻加粗中间只有 CJK 标点时不再改写）。
- 截图：/workspace/proma-android-shots/mobile-ui-v4/；contact-sheet.png。

## 2026-12-03 11:52 (UTC+8) 手机界面 v5 / 发布 v0.19.58-android.5
- Chat 记忆上下文：窄屏下不再被工具栏溢出收进「更多」。按钮钉在输入栏并显示当前值（如「10 轮」/「无限」），点按打开底部弹层，滑块 0/5/10/15/20/∞，按对话持久化（与桌面相同）。`sendMessage` 自查确认 `contextLength` 随滑块变化（调到 10 后实际发出 10）。
- **Agent 模式发现**：桌面版与本移植的 Agent 输入栏从未有过「记忆上下文 N 轮」滑块。用户视频里的圆环是 `ContextUsageBadge`（token 用量），不是轮数控制。Agent 未新增该滑块；Chat 已恢复。
- 系统提示词：android.3/4 隐藏 ChatHeader 后入口丢失，现已加回手机顶栏 ⋯ 菜单，点按打开底部列表（直接写 `conversationPromptIdAtom`，因 ⋯ 在 ConversationProvider 之外）。
- Agent 权限模式（⚡）：窄屏不再点按循环（标签一闪而过）。改为打开底部弹层，列出全部模式（名称+一行说明，当前项打勾）；点选即应用并关闭。工具栏 ⚡ 旁常驻短标签芯片（「自动」/「计划」），360px 与模型选择器并列不溢出。桌面仍为点按循环。
- 未改输入框虚线边框（用户确认不是问题）。
- 截图：/workspace/proma-android-shots/mobile-ui-v5/（360/412，深/浅，Chat/Agent，两个弹层与模式芯片）；contact-sheet.png。场景 `android/test/v5-scenes.mjs`，行为验证 `android/test/v5-verify.mjs`。
- 版本号 versionCode=5 / versionName=0.19.58-android.5；package-core 哈希已更新。
- 签名 arm64 release APK：/workspace/proma-android-apks/proma-android-arm64-v0.19.58-android.5-20261203-1152.apk
  大小 117467100 字节；SHA-256 `326643c470c6eb1d45eb3185182fef4bc9a9685f80e7bd423ad15b7c8b9dcc47`
  证书与 android.1–4 相同（SHA-256 c984ec9a…4de3），可覆盖安装。
- 预发布：v0.19.58-android.5。


## 2026-12-03 13:23 (UTC+8) 启动封面 / 附件弹层 / 联网与生图 / 发布 v0.19.58-android.6
- 启动封面：系统启动画面与窗口背景同一图标几何；封面至少 800 ms，随后状态与进度在图标下方淡入，界面就绪后交叉淡出。失败 / 不支持用户 / WebView 过旧立即显示说明；WebView 崩溃会回到封面。
- 附件：Chat 与 Agent 输入栏 📎 打开底部弹层「相册 / 拍照 / 文件」。相册用系统 Photo Picker（最多 20 张图或视频）；拍照走 FileProvider + CAMERA 权限（拒绝有中文提示，无相机设备会说明）；进程被杀可恢复刚拍的照片。图片 EXIF 校正、长边 2048、JPEG 85；视频按附件上限以文件附加。桌面仍是原来的单按钮。
- 联网：每个对话/会话单独记住开关。Chat 官方 DeepSeek 渠道走服务端联网工具（400 时先去掉历史回传块重试，再改用客户端 WebSearch/WebFetch）；阿里百炼走 enable_search + WebFetch；其它模型与 Agent 用客户端搜索（DeepSeek / 博查 / Tavily，自动按此顺序）。WebFetch 本机抓取优先，失败或近空再走 DeepSeek 抓取；拒绝本机/局域网地址。无 Key 时明确提示去「设置 → 联网搜索」，不会静默失效。不支持工具调用的模型（名称粗判）开关变淡并说明原因。360 px 下地球图标可能在「⋯」里，开启时有圆点。
- 生图：设置 → 生图模型（预设：方舟 Seedream、百炼异步轮询约 2 分钟超时、硅基流动立即下载 URL、智谱、OpenAI 兼容；可复用聊天渠道 Key）。配置默认渠道后 Chat/Agent 提供 generate_image 工具，只发提示词。Chat 图片作为回复附件；Agent 写入工作目录 generated-images/，工具卡片内联缩略图，点击看大图。安卓大图预览提供「保存到相册」（MediaStore Pictures/Proma），失败可重试。
- 宿主验证：`android/test/v6-verify.mjs` 全过（开关持久化、无 Key 搜索提示、工具不支持状态、生图渠道测试、Chat 附件、Agent 文件）。截图 `android/test/mobile-shots.mjs` + `v6-scenes.mjs`，360/412 深/浅，见 /workspace/proma-android-shots/mobile-ui-v6/contact-sheet.png。
- 单元测试：core 17、web-tools 14、image-gen 9、路径解析 2；`testArm64DebugUnitTest` 通过。electron 套件 414 通过、2 失败为上游 planning-manager 并行干扰（单独跑通过）。
- 版本号 versionCode=6 / versionName=0.19.58-android.6；package-core 哈希已更新。
- 签名 arm64 release APK：/workspace/proma-android-apks/proma-android-arm64-v0.19.58-android.6-20261203-1323.apk
  大小 117510460 字节；SHA-256 `9c9e55b18b5adea5004fecad1920ef2bdef7c1326de2f724e14cad9cbf2d6c72`
  证书与 android.1–5 相同（SHA-256 c984ec9a…4de3），可覆盖安装。
- 预发布：v0.19.58-android.6。


## v0.19.58-android.8（2026-12-04）
- Agent 子代理：dispatch_subagents 并行调度（自适应并发 / 用户可选全力模式、按服务商限速与 429 退避、联网、质检、看门狗、投票汇总、断点续跑），会话内实时子代理面板与设置页「子代理」。
- 修复：手机输入栏「⋯」更多菜单内的操作会先收起菜单再打开自己的弹层；弹层层级统一；底部弹层与系统对话框留出导航栏安全区。
## 科研模式（research 分支，计划随 v0.19.58-android.9 发布）
- 入口：模式切换第三项「科研」（Agent / Chat / 科研）；移动端路由 `research`、`research:<id>[:<tab>]`。
- 后端 `apps/electron/src/main/lib/research/`：
  - 文献源 OpenAlex / Semantic Scholar / arXiv / Crossref / DataCite（+ 可选联网搜索），退避 + 熔断 + 限速，单源宕机自动降级。
  - 六阶段流水线：界定问题 → 文献检索/筛选/卡片 → 综述与想法 → 方案（多分支评审，可附 CSV 做数据分析）→ 写作（每节一个子代理）→ 核查与导出。
  - 两种运行方式：共同研究（四个关口等用户确认/修改，修改触发 REFINE）、全自动；预算关口（token 上限）、停止/继续/中断恢复。
  - 质检：每阶段 PROCEED / REFINE / PIVOT；返工只重写被点名的节（其余沿用上一版）。看门狗：同一请求重复 3 次判原地打转。
  - 核查：引用逐条到 DOI/标题核验，编造引用删除，无出处数字/不被支持的句子标红。
  - 导出：Markdown、LaTeX（zip：main.tex + references.bib，ctexart）、Word（docx）、PDF（安卓 Kotlin `pdf.fromHtml` 离屏 WebView 打印；桌面 printToPDF）。
  - 统计：内置 TS 引擎（相关、t 检验、方差分析、卡方、回归）；装了 Python 时改用 pandas/SciPy/matplotlib。
  - 子代理执行：`research/hive-wiring.ts` 在注册 IPC 时经 `setResearchHiveFactory` 接到 **android.8 子代理运行内核**（`hive-android8.ts` 的 `SubagentHive`）：
    渠道级 AIMD 闸门（`SubagentManager.gate`，与 dispatch_subagents 共享限流状态）、「设置 → 子代理」的并发/全力模式/自适应、内核退避重试（尊重 Retry-After）、
    内核看门狗（卡住 → 重新分配，多次卡住/超时/单任务超预算 → 停止，消耗过快 → 降并发）、内核质检代理（科研评分标准 `RESEARCH_QA_RUBRIC`，抽查 + 打回重做，意见回灌给任务）、
    常驻进度通知与「全部停止」（`SubagentManager.registerExternal`）。设置里关掉子代理时退回内置并发池 `LocalHive`。逐句引用核查仍用科研自己的核查（带改写建议），模型可用子代理设置的质检模型。
- 界面 `renderer/components/research/`：首页 + 新建、侧栏项目列表、项目页（对话/关口卡片/子代理面板/阶段条）、文献库（排序、详情、PDF 预览复用 android.7 的 PdfViewer）、文稿（预览/引用出处/编辑/版本/导出）、知识库、分支对比；设置页「科研」。
- Python（可选下载，不打包）：设置 → 科研 → Python 数据分析 一键安装；Termux 包 42 个，固定版本 + SHA256（`research/python/termux-plan-*.json`），
  进度/取消/续传/重试、空间检查、卸载、清缓存。**实测（aarch64）：下载 52.5 MB（50.1 MiB），安装后 171.3 MiB（裁剪前 305 MB）**，宿主解包 14 s。
- 测试：`bun test apps/electron/src/main/lib/research/`（57 项）；宿主端到端 `android/test/research-e2e.mjs`（22 项）；截图 `android/test/research-scenes.mjs`（r01–r20）。

## v0.19.58-android.9（2026-12-04）
- 科研模式（Agent / Chat / 科研）：六阶段文献研究流水线、四个确认关口、文献库、文稿（引用核查/编辑/版本）、知识库、分支对比；导出 Markdown / LaTeX / Word / PDF；Python 数据分析可选下载；子代理跑在 android.8 子代理内核上。
- 思考深度统一控制（Codex 风格档位）：Agent / Chat 共用「模型 · 深度」；按模型默认档；自定义渠道按模型名自动识别或手动声明，可覆盖请求方言；「检测」按钮发一条极小请求探测。

## v0.19.58-android.10（2026-12-04）
- 联网搜索可自定义服务链：保留 DeepSeek / 博查 / Tavily，新增 Brave、Exa、Serper、Jina、Google 自定义搜索、SearXNG（自建）；支持自定义 HTTP 接口（请求方式、Key 位置、请求头、JSON 路径映射 + 解析预览）和联网模型（OpenAI 兼容，如 Perplexity sonar、通义 enable_search）。
- 多个服务可排序、单独开关，失败 / 限流 / 无结果时自动换下一个；Agent、子代理、科研模式共用这条链。已保存的旧配置升级后会迁移 Key 与当前选择。
- 每个服务可「检测」（条数 / 耗时 / 首条标题 / 失败原因）；联网模型可「拉取」/models，SearXNG 可「拉取」引擎与分类后勾选。Chat 模式下官方 DeepSeek / 百炼自带联网说明不变。

## v0.19.58-android.11（2026-12-04）
- DeepSeek 搜索可填可选的「接口地址」（默认官方 `https://api.deepseek.com/v1`，会自动补 /v1）。搜索和网页抓取（WebFetch 退回的 DeepSeek 抓取）都走这个地址；可同时启用官方和中转等多个 DeepSeek 服务，抓取按顺序失败换下一个。
- 填写中转站地址后必须使用该中转站自己的 Key，不会再复用官方 DeepSeek 模型渠道的 Key，避免把官方 Key 发到第三方。检测会分别测试搜索和抓取（https://example.com）。DeepSeek 结果用 `summary` 作为摘要（过长会截断）。
