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

## 阶段验证状态

| 阶段 | 项目 | 状态 | 证据 |
|---|---|---|---|
| M0 | x86_64 debug APK 构建 | ✅ | 160 MB，`apps/android/app/build/outputs/apk/x64/debug/` |
| M0 | 安装到模拟器 | ✅ | `adb install -r -g` Success |
| M0 | 首启解压 bootstrap | 进行中 | `usr.staging` 增长中（TCG 下很慢） |
| M0 | Node 启动 / 界面加载 / linker64 工具 / 终端 | 未验证 | 待 `android/test/device-verify.mjs` |
| M1–M7 | — | 未验证 | — |

截图目录：`/workspace/proma-android-shots/<阶段>/`。
