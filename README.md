# HAM

HAM 是一个本地优先的 AI Agent 客户端：多模型对话、通用 Agent、工作区、Skills、MCP、记忆、联网搜索（多服务回退）、生图模型、子代理和科研模式，配置和数据都留在你自己的设备上。提供 **Windows / macOS / Linux 桌面版**和**安卓本机版**。

> HAM 基于开源项目 [Proma](https://github.com/proma-ai/Proma)（作者 ErlichLiu，AGPL-3.0）开发，在其基础上加入了安卓本机移植与更多模型配置能力。本项目同样以 AGPL-3.0 协议开源，见 [LICENSE](LICENSE)。

## 下载

到 **[Releases](https://github.com/HenryHam88/ham/releases)** 下载：

| 平台 | 文件 |
| --- | --- |
| Windows | `HAM-Setup-<版本>.exe` |
| macOS Apple Silicon | `HAM-<版本>-arm64.dmg` |
| macOS Intel | `HAM-<版本>-x64.dmg` |
| Linux | `HAM-<版本>.AppImage` / `ham_<版本>_amd64.deb` |
| 安卓（arm64，Android 10+） | `HAM-android-arm64-<版本>.apk` |

- **Windows**：安装包没有代码签名，第一次运行如果出现「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」。安装时可以选择安装位置，会创建桌面快捷方式。
- **macOS**：未签名，第一次打开请在「访达」里右键 HAM →「打开」。
- **安卓**：可以直接覆盖安装之前的 Proma 安卓版（同一签名），手机上的配置会保留。

## 从 Proma 迁移

HAM 桌面版使用自己的配置目录 `~/.ham`。第一次启动时如果发现旧的 `~/.proma`，会提示一键导入模型渠道、Key、联网搜索等设置（只复制，不删除旧配置）；之后也可以在「设置 → 数据迁移 → 从 Proma 导入」里再次执行。无法解密的旧 Key 会列出来，按提示重新填写即可。

## 开发

```bash
bun install
bun run dev            # 启动桌面版开发环境
bun run typecheck
bun test
```

安卓版构建：`node android/scripts/package-core.mjs`，然后在 `apps/android` 里运行 `./gradlew assembleArm64Release`。

## 致谢与协议

- 上游项目：[proma-ai/Proma](https://github.com/proma-ai/Proma)，Copyright © 2024-2026 Erlich Liu，AGPL-3.0。
- HAM 的修改同样以 [AGPL-3.0](LICENSE) 发布，源代码见本仓库。
