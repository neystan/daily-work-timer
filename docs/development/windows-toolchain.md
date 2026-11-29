# Windows 桌面编译环境

本文区分当前通用开发入口与 2026-11-26 的本机安装记录。仓库不要求其他电脑拥有 F 盘，也不自动安装或重定位开发工具。

## 需要安装的组件

1. Microsoft Visual Studio 2022 Build Tools（无需完整 Visual Studio IDE）。
2. “使用 C++ 的桌面开发”工作负载中的 MSVC x64/x86 编译工具和一个 Windows SDK。
3. Rust stable MSVC 工具链，minimal 配置；版本至少满足 `src-tauri/Cargo.toml` 的 `package.rust-version`。
4. Node.js 版本满足 `package.json` 的 `engines.node`；项目使用 `.node-version` 记录默认版本。
5. WebView2 Runtime，供开发窗口和打包后程序运行。

## 当前开发入口与路径

```powershell
npm ci
npm run desktop:doctor
npm run desktop:dev
# 只构建程序
npm run desktop:build
# 完整构建并制作 Windows 安装包
npm run desktop:package
```

这些 npm 命令直接使用标准 Tauri／Cargo CLI。`desktop:doctor` 只检查当前环境和项目版本要求，不安装工具、不修改 PATH 或用户环境。桌面开发端口为 5174，浏览器预览 `npm run dev` 使用 5173。

工具位置由开发者已有的标准环境决定：

- 默认 Cargo 命令位于 `%USERPROFILE%\.cargo\bin`；自定义安装使用 `%CARGO_HOME%\bin`。相应目录需可由 PATH 找到。
- 自定义 Rust／Cargo 安装可设置 `RUSTUP_HOME`、`CARGO_HOME`；更改后重新打开终端。
- `CARGO_TARGET_DIR` 可指定编译输出目录；未设置且未通过 Cargo 配置覆盖时，本项目的 Cargo 产物通常位于 `src-tauri/target`。
- `TEMP`／`TMP` 等系统设置决定临时文件位置。仓库不强制指定磁盘或用户名。

`scripts/desktop.mjs` 仅为兼容旧调用保留，转发到标准 CLI，不再替子进程设置 F 盘工具链、缓存或临时目录。已有 F 盘配置可以继续通过开发者本机环境使用，无需写入仓库。

微软 Build Tools 首次安装需要管理员授权。安装器若显示 UAC，应由用户确认；本项目不绕过该授权。运行已打包的程序不需要这些源码开发工具。

## 2026-11-26 本机 F 盘安装记录

以下是该次安装与首次构建的历史证据，不是通用默认值，也不表示本次文档更新重新核验过所有组件。该次环境为 Windows 11 x64，已安装 Rust 1.100.0、Cargo 1.100.0、MSVC 14.44.35207 和 WebView2，并完成首次 Release 编译。

| 内容 | 路径 |
| --- | --- |
| Build Tools 主体 | `F:\DevTools\VisualStudio\BuildTools2022` |
| 微软共享组件建议路径 | `F:\DevTools\VisualStudio\Shared` |
| 微软下载缓存建议路径 | `F:\DevTools\VisualStudio\Cache`，安装后不保留包缓存 |
| Rust 工具链 | `F:\DevTools\rustup` |
| Cargo 工具及下载缓存 | `F:\DevTools\cargo` |
| 本项目 Rust 编译产物 | `F:\DevTools\cargo-targets\daily-work-timer` |
| 构建临时目录 | `F:\DevTools\Temp` |
| 已校验的官方安装器 | `F:\DevTools\Installers\DailyTimer-20261126` |

Build Tools安装退出3010（成功并请求重启）；未自动重启电脑，现有会话已完成首次release编译。`vswhere`已确认F盘Build Tools完整实例。

Windows SDK版本10.0.26100.9457，现已安装到 `F:\DevTools\WindowsSDK10`。KitsRoot10注册路径、Windows.h、kernel32.lib、rc.exe及UCRT开发分发副本均已在F盘验证。

初次SDK仍落在C盘，独立安装器检测到已有路径时拒绝更改。已通过原安装器卸载本次新增SDK；另定位到本次安装的UCRT开发分发包保留旧根路径。先暂存并校验原MSI和3个CAB，暂时移除这份开发文件，再安装SDK原10项功能到F，随后恢复原版本10.0.26624开发分发包。SDK重装和开发包恢复均退出0、无需重启。没有移动Program Files目录、手改注册表或使用目录联接。

此过程仅处理本次安装的开发文件，不变更Windows自带运行库。原始日志在F盘安装器目录；初始证据 `artifacts/sdk-install-location-evidence.txt`，完成核验 `artifacts/verification/f-toolchain.json`。

微软Installer自身、Windows Installer缓存和部分系统共享组件仍位于C盘；不承诺C盘零占用。

## 官方来源

- [Tauri Windows 前置要求](https://v2.tauri.app/start/prerequisites/)
- [Tauri Windows 官方支持 MSVC target](https://v2.tauri.app/distribute/windows-installer/)
- [Visual Studio 安装与管理员要求](https://learn.microsoft.com/en-us/visualstudio/install/install-visual-studio?view=visualstudio)
- [官方 Build Tools 安装器](https://aka.ms/vs/17/release/vs_BuildTools.exe)
- [官方 Rust 安装器](https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe)

该次用户同意安装开发工具并明确指定 F 盘，安装器保存在上述目录，不提交到 Git。历史日志只记录当时状态；其他电脑应按自己的工具位置配置环境。
