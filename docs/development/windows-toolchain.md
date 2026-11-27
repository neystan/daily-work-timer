# Windows 桌面编译环境

当前机器：Windows 11 x64、Node可用、WebView2已安装；Rust1.100.0、Cargo1.100.0及MSVC14.44.35207已安装。Tauri首次release编译成功。当前进程不是管理员。

## 需要安装的组件

1. Microsoft Visual Studio 2022 Build Tools（无需完整 Visual Studio IDE）。
2. “使用 C++ 的桌面开发”工作负载中的 MSVC x64/x86 编译工具和一个 Windows SDK。
3. Rust stable MSVC 工具链，minimal 配置；按用户要求放F盘，无需改写系统 PATH。

## 已确认的 F 盘位置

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

`npm run desktop:dev`、`desktop:build`、`desktop:check` 通过 `scripts/desktop.mjs` 为子进程配置上述 Rust 路径，不修改系统 PATH；桌面开发端口5174与浏览器预览5173分开。

微软 Build Tools 首次安装需要管理员授权。安装器若显示 UAC，应由用户确认；本项目不绕过该授权。

## 官方来源

- [Tauri Windows 前置要求](https://v2.tauri.app/start/prerequisites/)
- [Tauri Windows 官方支持 MSVC target](https://v2.tauri.app/distribute/windows-installer/)
- [Visual Studio 安装与管理员要求](https://learn.microsoft.com/en-us/visualstudio/install/install-visual-studio?view=visualstudio)
- [官方 Build Tools 安装器](https://aka.ms/vs/17/release/vs_BuildTools.exe)
- [官方 Rust 安装器](https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe)

用户已同意安装开发工具，并明确指定F盘。安装器已复制到上述F盘位置，不提交到Git。完成后验证工具，再继续桌面构建和性能采样。
