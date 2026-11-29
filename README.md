# 时迹

Windows 11 x64 个人工作与学习计时器。使用 Tauri 2、Svelte 5、TypeScript 和 Rust，任务与记录保存在本地 SQLite 文件中，无需账号。

## 当前版本

0.2.0 测试版。已实现：

- 每日、每周、自定义分钟周期和永久累计任务，支持有效期、备注、拖拽排序与同名任务。
- 居中机械翻页倒计时、剩余圆环与自然超时；到点不强制停止，每个周期可播放一次已选三声提示音。
- 完成会补足本周期目标并暂停该任务，补时计入投入和累计；已超时不扣减，取消完成标记不扣回时间。
- 可收起的左侧任务栏。点击卡片只切换查看，开始另一项才切换计时；可直接编辑已投入时长。
- 历史统计提供日期范围、自动聚合趋势与任务占比，悬停查看明细，保留记录的补记、编辑和删除。
- 桌面小窗空闲只显示时间，悬停显示任务、置顶、返回主窗口与开始／暂停，支持拖动和边缘拉伸。
- 系统全屏沉浸模式，以及窗口过渡；主界面与小窗互斥复用一个 WebView。
- 浅色／深色切换、应用时区、导入导出、单实例和任务栏最小化恢复。
- Rust 实际计时与事务保存；退出、睡眠或休眠时暂停，重开保持暂停，不补计离线时间。

当前内存占用已获接受，不再以 30 MiB 作为开发或发布门槛。长时间资源趋势、真实系统休眠、安装升级卸载与不同 DPI 的完整检查仍暂缓，因此继续标为测试版。自动检查不代表这些场景已验收。

## 下载与使用

版本附件统一放在 [GitHub Releases](https://github.com/neystan/daily-work-timer/releases)，是否已发布和可下载文件以该页面为准。

| 文件 | 用途 |
| --- | --- |
| `时迹_0.2.0_x64-setup.exe` | NSIS 安装包，提供安装、快捷方式与卸载入口 |
| `时迹_0.2.0_x64.exe` | 免安装独立程序，数据仍保存到 AppData |
| `SHA256SUMS.txt` | 下载文件的 SHA-256 校验值 |
| `release-manifest.json` | 构建来源、文件信息与检查范围 |

运行不需要 Rust、Node.js 或 C++ 开发工具，需要 WebView2 Runtime。安装包在缺少时下载运行时；独立程序需电脑已有运行时。本次个人测试构建未签名。

安装包可自选目录，同名产品安装时尝试沿用已有位置；首次安装时若存在 F 盘，默认使用 `F:\Applications\DailyTimer`，否则沿用安装器默认位置。独立程序可放在自行选择的目录。历史“每日工作计时器”与“时迹”的名称不同，更名升级识别尚未实测，不承诺自动替换旧安装项。

本版变化与升级说明见 [0.2.0 版本说明](docs/releases/v0.2.0.md)。

## 数据与迁移

正式数据位置：`%APPDATA%\com.dailyworktimer.desktop\daily-timer.sqlite3`。设置页的导出说明显示实际路径。

- 开发版与打包版按既定需求共用此文件；浏览器预览和测试探针使用独立数据。
- 运行时用“导出数据”获得一致备份，直接复制数据库前须正常退出。
- 导入追加新 TaskID／RecordID，本地已有内容优先，重复导入不重复累计，也不会启动外来的运行状态。
- 当前数据格式为 v3，支持迁移已有 v1／v2。升级前先备份；旧程序不保证读取已升级文件，不要直接用旧版打开升级后的库。
- 正式库不会自动导入演示任务；预览 JSON 与正式 SQLite 备份格式不同。

## 源码开发

Node.js 版本见 `.node-version`，Rust 最低版本见 `src-tauri/Cargo.toml`。Windows 开发还需 MSVC C++ Build Tools、Windows SDK 和 WebView2。工具可放在自选磁盘，通过 PATH 或标准 Rust 环境变量配置；仓库命令不绑定开发者目录。

```powershell
npm ci
npm run desktop:doctor
npm run desktop:dev
```

仅预览前端：

```powershell
npm run dev
```

主页面为 `http://127.0.0.1:5173/`，小窗预览为 `http://127.0.0.1:5173/timer.html`；桌面开发使用 5174 端口。浏览器使用独立演示数据。

```powershell
# 编译前端与正式程序，不生成安装包
npm run desktop:build

# 完整编译并制作 NSIS 安装包
npm run desktop:package

# 仅对已经构建好的正式程序制作安装包
npm run desktop:bundle
```

默认发布构建只包含正式入口；内部探针必须显式启用 `internal-probes`，不作为安装包附件。`scripts/desktop.mjs` 仅保留旧脚本兼容入口，不再设置本机盘符。

## 检查与 CI

```powershell
npm run check
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib
cargo check --locked --manifest-path src-tauri/Cargo.toml --bin daily-work-timer
```

按改动范围选择检查，规则见 [AGENTS.md](AGENTS.md)。浏览器界面脚本已入库，先在另一终端运行 `npm run dev`，再运行 `npm run test:ui`，使用独立预览数据。

推送 main 后 [CI](.github/workflows/ci.yml) 自动执行依赖安装、类型检查、测试、前端构建和桌面编译检查，也支持手动触发。CI 不自动发布安装包，不替代真实桌面交互、资源或长时间验收。

## 项目资料

- [PRD](docs/PRD.md)：当前确认的功能与边界。
- [DESIGN.md](DESIGN.md)：当前浅深主题、布局与视觉约束。
- [PRODUCT.md](PRODUCT.md)：产品上下文。
- [开发进度](docs/development/progress.md)：当前状态与暂缓项目。
- [不使用桌面输入的检查](docs/development/programmatic-testing.md)：隔离探针与资源统计。

旧预览和开发报告作为历史证据保留，其版本、测试数量及未完成项只代表当时状态。
