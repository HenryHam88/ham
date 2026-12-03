# Proma Android

Proma 的**完全本地**安卓移植：对话、Agent、终端、内置浏览器和工具都在手机上运行，不依赖云端中转。

本仓库基于开源项目 [Proma](https://github.com/proma-ai/Proma)（AGPL-3.0）移植，功能与协议尽量与上游对齐。上游桌面版的介绍与商业版说明见原仓库；本仓库只发布安卓版。

> **尚未在真机上测试。** 这一版按构建与宿主侧检查打包，跳过了模拟器与手机实测。请先按 [手机实测清单](docs/PHONE-TEST.md) 试用，并把问题与日志反馈回来。验证记录见 [VERIFICATION.md](VERIFICATION.md)。

## 下载

请到 **[Releases](https://github.com/HenryHam88/proma-android/releases)** 下载预览版 APK：

- 文件：`proma-android-arm64-v0.19.58-android.10.apk`（约 122 MB）
- 适用：64 位 ARM 手机（目前几乎所有安卓手机）
- 系统：Android 10 及以上
- 当前预览版：[v0.19.58-android.10](https://github.com/HenryHam88/proma-android/releases/tag/v0.19.58-android.10)

本仓库不提供 x86_64 模拟器用调试包。

## 安装说明

1. 已安装 **v0.19.58-android.1 / .2 / .3 / .4 / .5 / .6 / .7 / .8 / .9** 的可直接覆盖安装（签名密钥相同）。若安装失败，请先卸载再装。更早的测试包签名不同，需要先卸载。
2. 用手机浏览器打开上面的 Release 页面，下载 APK。
3. 打开 APK，按系统提示**允许安装未知来源应用**。
4. 请在**机主空间**安装。应用分身、双开、工作资料、次用户暂不支持。
5. **首次启动**会解压命令行工具和内核（约 150 MB），真机大约需要几分钟。请保持应用在前台，不要强制结束。
6. 启动后到设置里配置模型渠道和 API Key，再按 [手机实测清单](docs/PHONE-TEST.md) 逐项试用。

## 主要能力（预览）

- Chat / Agent / 计划模式，工作区文件读写，Skills / MCP
- 应用内终端（xterm.js + node-pty）与触屏快捷键栏
- Agent 内置浏览器（系统 WebView）
- 提醒、精确闹钟、定时任务
- 系统日历同步
- 按需安装 Ubuntu（proot）与 Office 预览
- 存储访问授权、分享到 Proma、诊断日志导出

下列功能已写入本预览包，但**还没有在真机或模拟器上跑过**，请特别留意：

- `curl` 等工具的 HTTPS 下载
- Ubuntu 一键安装
- OfficeCLI 预览
- 日历同步
- 终端快捷键栏
- Agent 浏览器
- 精确闹钟 / 后台提醒

更完整的对等与偏差说明见 [VERIFICATION.md](VERIFICATION.md) 和 [docs/IPC-PARITY.md](docs/IPC-PARITY.md)。

## 许可

[GNU Affero General Public License v3.0](LICENSE)（与上游 Proma 相同）。

---

## English

**Proma Android** is a fully local Android port of [Proma](https://github.com/proma-ai/Proma). The agent, terminal, and browser run on the phone. This repository is AGPL-3.0, same as upstream.

**This build has not been tested on a real phone.** Download the preview APK from [Releases](https://github.com/HenryHam88/proma-android/releases) (`proma-android-arm64-v0.19.58-android.10.apk`, Android 10+, 64-bit ARM). If you already have v0.19.58-android.1 through .9, you can upgrade in place (same signing key); if the install fails, uninstall first. Earlier test builds used a different key and must be uninstalled. Allow installation from unknown sources, and keep the app in the foreground while the first launch unpacks for a few minutes.

See [docs/PHONE-TEST.md](docs/PHONE-TEST.md) for a hands-on test list and [VERIFICATION.md](VERIFICATION.md) for what was (and was not) verified. Known untested areas include HTTPS curl, Ubuntu install, OfficeCLI, calendar sync, the terminal shortcut bar, the agent browser, and exact alarms.
