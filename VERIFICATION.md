# Proma Android 验证记录

> 本文件只记录**实际做过**的验证。未在设备上跑过的项目明确标注「未验证」。
> IPC 全量对等清单：`docs/IPC-PARITY.md`（`bun android/parity/ipc-parity.ts` 生成；`--runtime <url> <token>` 可对设备上运行的内核核对注册情况）。

## 验证环境
- 构建机：Linux x86_64，JDK 17，Android SDK 35，NDK（node-pty 交叉编译）。
- 模拟器：`proma35`（android-35 google_apis_playstore x86_64），**TCG 软件模拟**（宿主嵌套 KVM 创建 vCPU 触发 `kvm_spurious_fault`，见下）。
  TCG 单线程，系统服务频繁 ANR；冷启动约 15 分钟，APK 安装 6 分钟，首启解压 bootstrap（143 MB / 2541 文件）约 2–3 MB/分钟。
  因此设备侧时间数据**不代表真机性能**（真机预期快 20 倍以上）。
- 首启前执行 `adb shell cmd package compile -m speed -f ai.proma.android`，否则 TCG 下 Application 启动超过系统时限被判 ANR（真机无此问题，未改代码）。

## 偏差记录（相对已批准方案）

| # | 偏差 | 原因 | 影响 / 缓解 |
|---|---|---|---|
| 1 | **targetSdk 34**（未回退到 28），minSdk 29 | 采用已批准的 W^X 合规方案：Node 作为 `jniLibs/<abi>/libnode.so` 从 nativeLibraryDir 执行；bash/git 等前缀程序经 termux-exec linker 变体以 `/system/bin/linker64` 启动 | 无需 targetSdk 28；minSdk 29 ≤ targetSdk 34，无冲突。代价：所有子进程依赖 `LD_PRELOAD=libtermux-exec-linker-ld-preload.so`，静态链接或自行清空环境变量的程序需单独处理 |
| 2 | 终端用 **xterm.js + node-pty**（未用 Termux terminal-view） | 与桌面完全同一套终端代码，Agent 共享终端、快照、ack 流控原样可用 | 中文输入法与快捷键栏需在 WebView 内实现（M4 验证项）；未验证前不宣称完成 |
| 3 | 界面 ↔ 内核走 **127.0.0.1 环回 + 令牌** | 复用上游网关协议，零改动 | 只绑定 127.0.0.1；令牌只经 `window.PromaAndroid.getConnection()` 注入本应用 WebView，不写入外部存储、不出现在 URL/日志；其它 App 能连端口但无令牌即 401，失败次数限流锁定 |
| 4 | **仅主用户**（工作资料/多用户不支持） | 前缀路径固定 `/data/data/ai.proma.android`（Termux 包按固定前缀编译，等长替换） | 次用户/工作资料下数据目录为 `/data/user/<n>/…`，前缀不可用；启动时检测并提示（**待实现**） |
| 5 | **Agent 浏览器 = 系统 WebView + WebView 远程调试（CDP）** | 让上游 `browser-controller.ts`（15 个 Browser* 工具）原样运行：Accessibility/DOM/Input/Overlay/Runtime 全走真实 CDP | **暴露面**：开启 `WebView.setWebContentsDebuggingEnabled(true)` 后，本进程所有 WebView（含主界面）可被**通过 adb 连接的电脑**用 chrome://inspect 检查；Chromium 只接受同 UID（本应用内核）与 adb shell 连接，其它 App 无法连接。只在首次使用 Agent 浏览器时开启（Debug 包默认开启）。设置开关与说明（**待实现**）。另：标签页 WebView 叠加在界面上，**App 在后台时页面渲染暂停**，截图/布局类操作需前台 |
| 6 | 受管浏览器非 Web 协议（intent:/market:/tel: 等）在宿主侧拦截 | 安卓 `shouldOverrideUrlLoading` 是同步回调，无法等待 Node 判定 | 与桌面 `assertSafeBrowserUrl` 语义一致（只放行 http/https/about/data/blob/proma-file） |
| 7 | `sharp` 改为宿主 Bitmap 实现 | sharp 预编译库无 Android 版 | 支持 metadata/resize/flatten/jpeg/png/toBuffer；不支持的操作抛明确错误 |
| 8 | `safeStorage` 主密钥由 Android Keystore 包裹 | 替代 Electron safeStorage | 卸载后密钥丢失，已加密凭据不可恢复（与桌面换机一致） |

## 模拟器速度尝试（05:10–06:10）
- 多线程 TCG（`-qemu -accel tcg,thread=multi`，QEMU 提示 *Guest not yet converted to MTTCG*）：CPU 占用升到 ~270%，
  但 Android 35 冷启动 21 分钟仍未完成且 system_server 重启；Android 30 冷启动 22 分钟完成，但安装 160 MB APK 时
  两次触发 `WATCHDOG KILLING SYSTEM PROCESS: Blocked in handler on main thread`（system_server 被看门狗杀死）。
  结论：MTTCG 下 Android 来宾不稳定，回到单线程 TCG（API 35 上 APK 安装曾成功）。
- `adb install` 在 API 30 上报 `PackageManagerInternal.freeStorage` NPE（系统未就绪时的已知问题），改用 `adb push` + `pm install`。

## 宿主 KVM 尝试
- `emulator -accel-check`：KVM 可用；`kvm_intel nested=Y`。启动 `-accel on` 时 dmesg 出现 `kvm_spurious_fault`（vCPU 创建），emulator 无输出。按指示只尝试，未深入；改用 TCG。


## 本轮发现与修复（2026-12-03 08:00–08:20 UTC+8）
| # | 问题 | 发现方式 | 处理 | 状态 |
|---|---|---|---|---|
| 1 | 界面白屏：系统 WebView 83 缺 `Intl.Segmenter` | 设备 WebView CDP 控制台 | 补丁 + 构建目标 chrome83 | 已修，待设备复验 |
| 2 | 服务器包误含桌面 index.ts（ipc.ts `import('./index')`）→ 首次调用重复注册 IPC → 降级模式 | 宿主内核日志 | build.ts 重定向 | 已修；宿主内核复测无「second handler」 |
| 3 | 设置页 360 宽内容被挤成一列 | 宿主渲染 | 窄屏两级导航（列表→详情） | 宿主渲染复查通过 |
| 4 | 平板无底部导航，无法进入计划/技能/设置 | 宿主渲染 | 平板显示底部导航 | 宿主渲染复查通过 |
| 5 | 平板工作区面板高度不足（845/960） | 宿主渲染测量 | 面板 fixed 全高 | 宿主渲染复查通过 |
| 6 | 手机会话页标题重复两行 | 宿主渲染 | 顶栏在会话视图不再显示标题 | 宿主渲染复查通过 |
| 7 | 模拟器 qemu 被宿主 OOM 杀死（宿主 Chrome + 内核 + gradle 并行） | dmesg | 冷启动重来；布局检查与构建错开 | 运维问题，非应用缺陷 |

宿主渲染（**host-rendered，非设备**）截图：`proma-android-shots/M3-host-rendered/`（360×800、600×960，亮/暗，会话列表、Chat、Agent 工具卡片、工作区面板、计划、技能、设置）。
降级修复后 Agent 工具卡片正常渲染（「执行过程：1 次工具调用」、工具结果、hello.md 文件卡片）。
已知：手机端计划页截图步骤曾因点击过快未切换（脚本问题，已改为分步等待）。

## 阶段验证状态（2026-12-03 07:45 UTC+8 更新）

> 设备：proma30（android-30 google_apis x86_64，单线程 TCG，`emulator-5554`）。mock = `android/test/mock-llm.mjs`（宿主 :18080，模拟器经 10.0.2.2）。
> **重要更正**：06:50–07:05 用 `adb shell run-as` 手动跑通的 bash/git/rg/npm/终端，`run-as` 进程的 SELinux 域是 `runas_app`（允许直接 exec 数据目录文件），
> **不代表应用本身**（`untrusted_app`）。应用内实测见下方 run2：前缀程序直接 execve 被 `avc: denied { execute_no_trans }` 拒绝。

| 阶段 | 项目 | 状态 | 证据 |
|---|---|---|---|
| M0 | x86_64 debug APK 构建/安装（pm install） | ✅ | 160 MB；`proma-android-logs/device-run2.log` |
| M0 | 首启解压（bootstrap 2540 文件 143 s；core 14038 文件 136 s） | ✅ | logcat `PromaInstaller … 安装完成`；快照 `unpacked` |
| M0 | Node 24 内核启动、网关 health、令牌鉴权（无令牌 401、错误令牌拒绝） | ✅ | `results-m0-m1-m2.json`；内核就绪 67 s（TCG） |
| M0 | 原生插件 node-pty 加载（.so 扩展修复后） | ✅ | 终端运行时就绪并创建 pty（probe-term.json pid 12217） |
| M0 | 前缀程序在应用域内执行（bash/git/rg/npm） | ✅ run3（07:46）终端内 bash/node/git/rg/npm/npx 全部通过、中文输出通过 | 先前 ❌ 记录： run2：`execvp(3) failed.: Permission denied`、Agent Bash `spawn sh EACCES`。根因：termux-exec 2.5 用 `TERMUX_APP__LEGACY_DATA_DIR`（默认 /data/data/com.termux）判断是否改走 linker64。已设置该变量；run-as 下日志确认 `is_exe_under_termux_app_data_dir: '1'` → `/system/bin/linker64`。run3 待应用域复验 |
| M0 | 界面渲染（WebView） | ❌→修复待复验 | 08:00 经 WebView CDP 抓取：模拟器系统 WebView = Chromium 83，`Intl.Segmenter is not a constructor`，React 未挂载（body 只有悬浮按钮）。已修：vite target chrome83 + core-js + Intl.Segmenter 兼容实现；WebView<83 时宿主给更新指引。旧记录： 截图 `M0-run2/12-ui-loaded.png`：System UI ANR 对话框遮挡，背景可见移动端悬浮按钮（说明页面已加载），内容未确认 |
| M1 | 渠道创建（API Key 经 Keystore 主密钥加密）、解密 | ✅ | device-verify |
| M1 | Chat 端到端：建对话 → 发送 → 流式分块（经 10.0.2.2 mock）→ 完成 → 消息持久化 | ✅（mock） | `Mock 回`、`复：你好 A…`；chat:get-messages 含用户+助手 |
| M1 | 边界：无效渠道 → `chat:stream:error`「渠道不存在」 | ✅ | device-verify |
| M2 | Agent 会话 + mock 模型工具调用：Write（中文内容）、Read 读回 | ✅（mock） | `Agent write/read` 两项 |
| M2 | Agent Bash 工具 | ✅ run3（mock，输出含 AGENT_42；get-sdk-messages 持久化 ✅） | 先前 ❌： tool_result `spawn sh EACCES`（probe-agent-sdk.json） |
| M0 | curl https（网络+CA） | ❌ 未确认 | run3 25 s 内无 curl 输出（模拟器外网或超时，待查） |
| M3 | 布局（宿主渲染，**host-rendered，非设备**） | 部分 | `proma-android-shots/M3-host-rendered/`：360×800、600×960 亮/暗。引导教程页 360 宽裁切 → 已修（窄屏上下堆叠），宿主渲染复查通过；主界面未截到（引导未走完） |
| M4–M7 | — | 未验证 | — |

## 最终打包轮（M4–M7 收尾）——**按用户要求未做任何设备/模拟器测试**
> 以下新功能**从未在手机或模拟器上运行过**，只做了宿主侧检查。手机实测清单：`docs/PHONE-TEST.md`。

| 项目 | 宿主侧检查 | 设备 |
|---|---|---|
| m2p 计划模式用例：每次发送带 permissionModeOverride（与上游渲染进程一致） | `node --check` 通过 | 未运行 |
| M5 日历同步（CalendarContract 实现 EventKit 7 命令）、设置链接映射 | Kotlin 编译通过；导出函数与上游逐一一致 | **未验证** |
| DNS：按系统 DNS 生成 `$PREFIX/etc/resolv.conf` + 223.5.5.5/119.29.29.29/1.1.1.1/8.8.8.8 兜底，网络变化自动更新，同步进 Ubuntu；`~/.curlrc` 连接超时 20 s；CA 变量（SSL_CERT_FILE/CURL_CA_BUNDLE/GIT_SSL_CAINFO/NODE_EXTRA_CA_CERTS）指向前缀中存在的 `etc/tls/cert.pem` | 编译通过 | **未验证**（此前 curl https ❌ 根因未定） |
| M4 终端触屏快捷键栏（Esc/Tab/Ctrl/Alt 一次性修饰/方向/Home/End/PgUp/PgDn/^C/常用符号） | tsc 通过 | **未验证**（软键盘交互） |
| M4 Agent 浏览器 WebView 调试开关（首次使用时开启 / 关闭；关闭立即生效，工具给出明确提示） | 编译通过 | **未验证** |
| M6 设置「本机（安卓）」：电池优化、精确闹钟、通知、所有文件访问、Ubuntu 安装/删除（镜像：清华/中科大/官方，apt 源同步）、OfficeCLI（Ubuntu 内运行，未装时回退内置解析器）、诊断日志导出 | tsc 通过；`bash -n proma-ubuntu` 通过；core zip 含 `bin/proma-ubuntu` 与 `resources/officecli/officecli` | **未验证**（OfficeCLI 在 proot 下能否运行未知；GitHub 在国内可能下载失败） |
| M7 次用户/工作资料检测 → 明确“不支持”提示，不启动内核 | 编译通过 | **未验证** |
| M7 安卓本地版隐藏 ☁ 连接按钮（退出登录/切换服务器随之不可达） | tsc 通过 | 未验证 |
| M7 release 签名：`/workspace/proma-android-signing/`（RSA 4096，不入库），SHA-256 `c984ec9a…7e4de3` | `apksigner verify` 通过 | — |

构建：server 构建 ✅；mobile tsc 仅上游既有 1 处（model-logo.ts）；server tsc 442 处均在上游桌面代码与 `ws` 类型缺失（既有，打包不受影响）；JVM 单测 6/6 ✅；
APK：`/workspace/proma-android-apks/proma-arm64-release-20261203-0913.apk`（117 MB，release 签名）、`proma-x64-debug-20261203-0913.apk`（160 MB，debug 签名，仅模拟器）；旧包移至 `old/` 并加 `-OLD` 后缀。

## 2026-12-03 11:52 (UTC+8) v0.19.58-android.5（宿主渲染 + 单元测试）
- `apps/mobile` tsc：通过（忽略既有 model-logo 报错）。
- JVM 单测 `testArm64DebugUnitTest`：9/9 通过（ZipExtractor 6、NetworkChangeTracker 2、BackgroundGuard 1）。
- 宿主截图（`android/test/mobile-shots.mjs` + `v5-scenes.mjs`，内核 :28900，视口 360×800 与 412×915，深色/浅色）：Chat 工具栏可见记忆上下文芯片；弹层标题为「记忆上下文 {当前值}」，滑块可调到 10 轮；⋯ 菜单含系统提示词并打开列表弹层；Agent 工具栏 ⚡ 旁显示「自动」/「计划」芯片，360px 无横向溢出；权限弹层列出「完全自动」「计划模式」及说明，当前项打勾，选择后芯片更新、弹层关闭。
- 行为验证（`android/test/v5-verify.mjs`）：将记忆上下文调到 10 轮后拦截 `electronAPI.sendMessage`，载荷中 `contextLength === 10`。权限模式选择「计划」后 `window.__promaPermissionMode` 与按钮 `data-mode` 均为 `plan`。Agent 工具栏无 `pm-context` 轮数控件（与桌面一致）。
- 签名：`apksigner verify` 通过（v2）；证书 SHA-256 `c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3`（与 android.1–4 相同）。APK versionCode=5、versionName=0.19.58-android.5、abi arm64-v8a、minSdk 29。
- **未在真机或模拟器上安装本版。**


## 2026-12-04 00:03 (UTC+8) v0.19.58-android.7（宿主渲染 + 单元测试 + mock 端到端）
- 生图设置重做（对齐 ChannelForm）：自定义 OpenAI 兼容渠道、拉取模型（生图模型排前并标「生图」）、逐模型开关与手动添加、配置级启用、默认模型精确到「配置+模型」、android.6 单字段配置迁移、测试连接（不足 1 秒显示毫秒）、Chat/Agent `generate_image` 可选 model 参数；停用的配置/模型不会被调用。
- Agent 生图结果固定出现在回复正文（缩略图 + 大图 + 保存到相册），不依赖展开「执行过程」；图片文件芯片也会预览。回归测试覆盖「工具结果 + 助手文字提到文件名」、JSON 持久化往返（重启/重开旧会话）。
- 启动封面最短停留改为 2 秒，从封面第一帧起算（避开系统启动画面吃掉时间）；图标和状态淡入后与界面交叉淡出；内核未就绪则保持封面并显示进度。Kotlin 单测覆盖计时。
- 应用内文档查看器：修复 Android 上 PDF 预览（根因是服务端未注册 `proma-file://` 协议，所有 `/proma-file/<token>` 返回 404，界面被误报成「文件过大」）。PdfViewer 支持连续滚动、双指缩放、页码与跳转、懒渲染；内核打包 pdfjs-dist 及 cmaps/字体。docx/xlsx/pptx 以及 doc/xls/ppt/rtf/odt/epub/csv 纯 JS 预览；txt/md/code/html/图片也可打开。每个预览页提供「用其它应用打开 / 分享 / 保存到手机」（Kotlin FileProvider / MediaStore）。
- 单元测试（bun）：469 项中 467 通过；失败的 2 项是既有的 planning-database 交叉污染，单独跑通过，与本版改动无关。`tsc`：本版改动文件无新增产品代码报错；既有 `model-logo.ts` TS2353（`ark-coding-plan`）及若干测试文件 TS2532 仍在。Gradle `testArm64ReleaseUnitTest`：通过。
- 宿主端到端（`android/test/v7-verify.mjs`，内核 :28907 + mock LLM :18087 + mock 生图/模型列表 :18088）：26 项全部通过（拉取模型、保存默认、复用已存 Key、测试连接成功与精确错误、Chat 默认/指定/停用模型、停用配置不被使用、Agent 写出文件、doc/xls/ppt/rtf/odt/ods/epub/csv/docx/xlsx/pptx 预览、越权拒绝、PDF 字节可读、内核 pdfjs 运行时存在）。
- 宿主截图（`android/test/mobile-shots.mjs` + `v7-scenes.mjs`，视口 360×800 与 412×915）：生图设置列表/表单/拉取/模型开关/测试连接（360px 无横向溢出）；Agent 与 Chat 回复正文内联生图及大图「保存到相册」；PDF 渲染、跳页与缩放；docx/xlsx/pptx/doc/xls/ppt/odt/ods/rtf/epub/csv/md/txt/html/png/code 预览及三个文档操作按钮。联系表：`/workspace/proma-android-shots/mobile-ui-v7/contact-sheet.png`。
- 签名：`apksigner verify` 通过（v2）；证书 SHA-256 `c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3`（与 android.1–6 相同）。APK versionCode=7、versionName=0.19.58-android.7、abi arm64-v8a、minSdk 29。大小 122,064,436 字节；SHA-256 `e40916a8fd6be2bfbe7cc3a653f2ed984930bc401ea0a95ba3c683d07f8bfc86`。
- **未在真机或模拟器上安装本版。** 未对真实生图服务商发过请求（无 Key；仅 mock）。启动封面只做了计时单测。打开方式 / 分享 / 保存到手机的 Kotlin 路径未在设备上跑过。超大 PDF 性能未在真机验证。

## 2026-12-03 13:23 (UTC+8) v0.19.58-android.6（宿主渲染 + 单元测试 + mock 端到端）
- `apps/mobile` tsc：通过（忽略既有 model-logo 报错）。
- JVM 单测 `testArm64DebugUnitTest`：通过。
- 单元测试（bun）：core 适配器与 DeepSeek 服务端工具 17/17；web-tools（搜索映射、离线、私网拦截、DeepSeek 抓取回退、原生结果映射、400 判定）14/14；生图服务商（DashScope 轮询/回退、审核拒绝、超时、鉴权）9/9；Agent 生图路径解析 2/2。
- 宿主端到端（`android/test/v6-verify.mjs`，内核 :28900 + mock LLM :18080 + 本脚本 mock 生图 :18081）：联网开关按对话持久化；无搜索 Key 时 `web-services:status` 的 native/searchProvider 为空；`deepseek-r1` 报告 toolsUnsupported；生图渠道保存为默认且测试成功；Chat WebSearch 无 Key 时返回去设置说明；Chat generate_image 把 PNG 附到回复（请求体只有 prompt）；Agent generate_image 在工作目录写出图片文件。全部通过。
- 宿主截图（`android/test/mobile-shots.mjs` + `v6-scenes.mjs`，视口 360×800 与 412×915，深色/浅色）：Chat 回复附件图与 360 px 工具栏；⋯ 溢出菜单中的联网开关；大图预览「保存到相册」；附件弹层「相册 / 拍照 / 文件」；Agent 工具卡片内联缩略图；设置「联网搜索」「生图模型」及添加表单。联系表：`/workspace/proma-android-shots/mobile-ui-v6/contact-sheet.png`。
- 签名：`apksigner verify` 通过（v2）；证书 SHA-256 `c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3`（与 android.1–5 相同）。APK versionCode=6、versionName=0.19.58-android.6、abi arm64-v8a、minSdk 29。大小 117,510,460 字节；SHA-256 `9c9e55b18b5adea5004fecad1920ef2bdef7c1326de2f724e14cad9cbf2d6c72`。
- **未在真机或模拟器上安装本版。** 未对真实 DeepSeek / 博查 / Tavily / 生图服务商发过请求（无 Key；仅 mock）。拍照、相册选择、启动封面、保存到相册未在设备上跑过。


## 2026-12-04 01:00 (UTC+8) v0.19.58-android.8（子代理 + 「更多」菜单弹层修复；宿主渲染 + 单元测试 + mock 端到端）
- 子代理引擎：subagents-core 38、subagents-manager 11、500 子代理规模测试、渲染层 store/runs 与超时测试全部通过（模型调用均为 mock LLM，含 429 退避）。
- 变基到 547f315f 后 electron 全量：527 通过 / 2 失败（agent-session-manager 缺 electron dialog、planning-manager 需 electron 二进制，均为既有环境问题）。
- 宿主 Playwright：子代理 13 个场景 × 360/412 × 深/浅（`/workspace/proma-android-shots/mobile-ui-v8/contact-sheet.jpg`）；「更多」菜单回归 8 个场景 360 深/浅全部通过（⋯ → 📎 后「添加附件」在最上层，相册/拍照/文件可点且在导航栏之上；后续文件/文件夹选择框按钮不被导航栏遮挡）。
- Kotlin 单元测试 20 通过（含 SubagentProgressTest）。
- 签名：证书 SHA-256 `c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3`（与 android.1–7 相同）。versionCode=8、versionName=0.19.58-android.8、arm64-v8a。大小 122,117,324 字节；SHA-256 `176f31a2b2fb70022a8a1c462e6bff15ce5e7aa641d9a8d2bc54d83b98c43ae4`。
- 未在真机 / 模拟器上测试；安卓原生文件选择器未覆盖。
## 科研模式（阶段 1，宿主验证，2026-12-04 UTC+8）
- **单元测试**：`bun test apps/electron/src/main/lib/research/` → 57 pass / 0 fail（9 个文件：文献层、HTTP 退避熔断、核查、统计、导出、引擎六场景、Python 安装器、Python 后端）。
- **宿主端到端**（独立 HOME `/tmp/rx-home2`，内核 :28909，mock 文献接口 + mock 模型 :18093，Python 走 venv，PDF 走 headless Chrome）：
  `node android/test/research-e2e.mjs` → **22/22 通过**。共同研究模式 17 s、21,549 tokens、12 个子代理；核查：5 条引用 3 条通过 2 条删除、3 句标红；
  数据分析 engine=python（3 个检验、3 张图）；导出 md 10 KB / tex zip 1.8 KB / docx 77 KB / pdf 368 KB；全自动模式在 arXiv 宕机时降级完成；停止 → 继续跑完。
- **Python 包实测**：真实 Termux aarch64 包在宿主解包 → 42 包，下载 52.5 MB，安装 171.3 MiB，无 `__pycache__`/tests，ELF aarch64、路径已等长改写。设备上 import 自检**未验证**（无真机）。
- **截图**：`/workspace/proma-android-shots/mobile-ui-v9/{360,412}-{dark,light}/r01–r20.png`，联系表 `contact-{360,412}-{dark,light}-{0..3}.jpg`（16 张）；20 个场景 × 4 组无横向溢出。截图跑在 android.8 子代理内核上（分节写作无误判失败）。
- **阶段 2（已变基到 android.8 发布提交 7d5dcc71）**：`hive-android8.test.ts` 7 项（并发上限与闸门、429 退避、质检打回重做与上限、看门狗重新分配→停止、进度登记与全部停止、整条流水线跑在内核上、SubagentManager 外部工作）；
  研究 + 子代理单测合计 114 pass / 0 fail；宿主端到端重跑 **23/23**（新增「子代理内核（android.8）」：所有批次 engine = 子代理内核）。
- **仅 mock 验证**：学术接口与模型（mock）；安卓 PDF（Kotlin）未编译未上机；Python 在设备上的安装与运行。
- **触控目标**：科研页面内的筛选片、导出栏、重新核查、关闭按钮已放大到 ≥32 px；正文里的引用角标是行内文字，用透明扩展热区（after: 伪元素）放大点击范围。
  剩余 < 30 px 的只有共享组件：抽屉底部「用户 / 打开设置」28 px、密码框眼睛按钮 24×36，未改动。

## 2026-12-04 (UTC+8) v0.19.58-android.9（科研模式 + 思考深度；宿主 mock 验证）
- 合并 research + thinking 后：research/subagents/packages 单测 246 pass / 0 fail；research-e2e 23/23；v9-thinking-verify 103/103（mock 模型）；思考截图 360 深色 22/22 场景无溢出。
- 签名证书 SHA-256 c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3；versionCode=9、versionName=0.19.58-android.9、arm64-v8a。大小 122,264,048 字节；APK SHA-256 a40d96f6d088da10e3efa3df91c9edac21e1dcb88d99bc699760fb159f48991c。
- Kotlin（含 PdfExportHandlers）首次编译通过；未在真机 / 模拟器上测试（PDF 导出、Python 安装在设备上均未验证）。

## 2026-12-04 (UTC+8) v0.19.58-android.10（自定义联网搜索服务链；宿主 mock 验证）
- 新增搜索服务链：预置 8+3 种、自定义 HTTP、联网模型、检测 / 拉取、失败自动换下一个；旧配置迁移。research/subagents/packages 单测 246 pass / 0 fail；web-tools 49 pass / 0 fail（含新 search-services 单测）；research-e2e 23/23；v9-thinking-verify 103/103（mock 模型）。
- 宿主截图（`android/test/mobile-shots.mjs` + `ws-scenes.mjs`，视口 360×800 与 412×915，深色/浅色）：设置「联网搜索」服务列表（多服务、开关、顺序、当前搜索链）、添加类型、自定义接口编辑与「检测」解析预览、SearXNG「拉取」引擎/分类、联网模型检测预览。各场景无横向溢出。联系表：`/workspace/proma-android-shots/mobile-ui-websearch/sheet0.jpg`。
- 签名证书 SHA-256 c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3；versionCode=10、versionName=0.19.58-android.10、arm64-v8a。大小 122,274,944 字节；APK SHA-256 b6b2bb2cfad499202fad94cd9e996eef0ba47a608c199e3251ac2029e30ce3fc。
- 未在真机 / 模拟器上测试。根目录 `bun test` 中 document-parser / planning-manager / markdown-rich-text 曾出现失败，在基线 97947921 与本分支单独重跑均 35 pass / 0 fail，判断为全集并发时的偶发失败，非本分支回归。

## 2026-12-04 (UTC+8) v0.19.58-android.11（DeepSeek 中转站地址；宿主 mock 验证）
- DeepSeek 搜索支持自定义接口地址，搜索与抓取共用；多服务抓取回退；中转站不复用官方渠道 Key。research/subagents/packages + web-tools 单测 303 pass / 0 fail（其中 web-tools 57，含中转站 mock：规范化、不泄露官方 Key、抓取回退、检测分项）；前一组回归：research-e2e 与 thinking 未在本版重跑（本改动限于联网搜索 / 抓取路径，web-tools 与 subagents 单测已覆盖入口）。
- 宿主截图（360×800 深色）：DeepSeek 编辑页的「接口地址」与中转 Key 提示；「检测」同时显示搜索与抓取结果。无横向溢出。截图：`/workspace/proma-android-shots/mobile-ui-ds-relay/360-dark/d2-deepseek-editor.png`。
- 真机未测。对用户的中转 `https://www.hejuapi.com/v1` 做过一次真实搜索（5 条，约 643 毫秒）和一次真实抓取 example.com（成功，约 411 毫秒）。
- 签名证书 SHA-256 c984ec9a030b9e553d1cd6a017e09ea79ec8f6fc3e13cb3211c59ce6f27e4de3；versionCode=11、versionName=0.19.58-android.11、arm64-v8a。大小 122,281,344 字节；APK SHA-256 6a8abc1a37d3f85e991cc336c6345307ba722efa9e04f43c238d33bb6a00e4bd。
