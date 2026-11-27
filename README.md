# 每日 · 工作计时器

Windows 11 x64个人任务计时器，使用Tauri 2、Svelte 5、TypeScript和Rust，正式数据保存为本地SQLite单文件。

本仓库包含源码、测试、PRD与开发记录，不包含个人数据库、依赖目录、测试产物或安装包。文档中的本机路径与性能数据是开发记录，不是其他电脑上的默认安装位置或性能保证。

## 当前版本

0.1.0测试版已接入正式后台：

- 创建/编辑/删除任务，备注、拖拽排序、每日/每周/自定义分钟/永久累计安排。
- 倒计时与超时、暂停续记、切换任务建立新记录；完成标记独立于计时。
- Rust单调计时，实际运行片段按本机日期和周期分摊；历史目标保留。
- 每2秒检查点，暂停/修改立即事务保存；退出前暂停落盘，重新打开保持暂停，不计离线时间。
- 历史按日期、任务查看、筛选、补记和修正；历史只在可见记录页按需读取。
- 原生文件对话框导出一致单文件，导入追加并保留本地已有ID，重复导入不重复累计。
- 主界面和小悬浮界面复用一个WebView；置顶、拖动、草稿保留、单实例及到时一次声音提醒。
- 已接入Windows休眠/唤醒事件；保存失败会冻结计时截止点，避免把睡眠时间补计进去。

当前内存占用已获用户接受，30 MiB不再作为开发/发布硬性门槛，继续关注CPU和长期稳定性。8小时正式业务运行、真实系统休眠、安装/卸载的完整人工检查尚未完成，因此本版本标为测试版。

最新源码已增加应用时区设置、任务栏最小化恢复、全小窗非按钮区域拖动，以及B圆润提示音重复三遍；75项Node和37项Rust测试通过，开发模式窗口与真实通信脚本通过。用户要求先不继续构建Release，本轮未替换下述0.1.0交付文件。详情见`docs/development/2026-11-26-usability-timezone-result.md`。

2026-11-27源码界面已改为居中机械翻页计时，全部任务集中在可收起的左侧栏，不再设置独立任务页。设置增加浅色／深色并在本地记住选择；历史、任务编辑与小窗继承同一主题。83项Node测试、类型检查、前端构建及11组隔离浏览器检查通过；本次未重新编译桌面Release或替换安装包，详见`docs/development/2026-11-27-focus-interface-result.md`。

## 程序与安装包

本机交付目录：`F:\DevTools\DailyTimer\releases\0.1.0\`。

- `每日工作计时器_0.1.0_x64-setup.exe`：NSIS安装包，约2.37 MiB。首次安装在F盘存在时默认`F:\Applications\DailyTimer`，保留已有安装位置与自定义目录。
- `每日工作计时器.exe`：无需安装的单独程序，约5.54 MiB。
- `release-manifest.json`：文件SHA256、测试证据与未完成的检查。

运行程序无需Rust、Node.js或C++开发工具。需要WebView2 Runtime；Windows 11通常已有，安装包会在缺少时下载运行时。当前个人测试构建没有代码签名。

## 数据与迁移

正式数据文件默认位于`%APPDATA%\com.dailyworktimer.desktop\daily-timer.sqlite3`，设置页显示完整位置。

- 正常退出后可复制这个文件迁移；运行时使用导出按钮得到一致快照。
- 导入保留本地已有TaskID/RecordID，新增对象追加，外来运行状态不会启动本机计时。
- 正式库首次为空；原浏览器/WebView预览数据未删除，也不会自动把演示任务导入正式库。预览JSON与正式SQLite是不同格式。

## 源码开发

前端预览（保留独立演示数据）：

```powershell
npm install
npm run dev
```

主界面`http://127.0.0.1:5173/`，悬浮预览`http://127.0.0.1:5173/timer.html`。

```powershell
npm run check
npm test
npm run build
npm run desktop:dev
npm run desktop:build
npm run desktop:package
```

`scripts/desktop.mjs`将Rust工具链、Cargo缓存、编译和打包工具缓存指向`F:\DevTools`，不修改系统PATH。桌面开发端口为5174。`desktop:package`构建并生成NSIS安装包；`desktop:bundle`只打包已编译的正常候选文件。

其他Windows电脑如果已将Rust/Cargo配置到PATH，并安装MSVC C++ Build Tools、Windows SDK和WebView2，可直接使用标准Tauri入口，不依赖本项目的F盘工具链脚本：

```powershell
npm ci
npm run tauri -- dev
# 只构建正式程序
npm run tauri -- build --no-bundle
# 完整构建并制作NSIS安装包
npm run tauri -- build --config src-tauri/tauri.bundle.conf.json
```

桌面开发模式与打包版目前共用上述正式数据库；浏览器预览与独立测试探针的数据各自隔离。

内部探针需显式启用`internal-probes`，默认不构建，也不包含在安装包中：

```powershell
node scripts/desktop.mjs cargo test --manifest-path src-tauri/Cargo.toml --lib
node scripts/desktop.mjs cargo build --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,internal-probes --bin business-probe
npm run desktop:test-business
```

## 验证记录

- 最新源码Svelte/TypeScript检查0错误0警告，Node行为测试83项通过；Rust测试37项是前一轮已完成结果，本次未改Rust或重复运行。0.1.0原交付构建的历史记录见开发报告。
- 独立真实Tauri通信测试通过：创建、开始/暂停/续记、完成不暂停、历史、运行中导出、重复导入、关闭保存和重开暂停。
- 补充验证：3次独立业务进程强制终止后恢复暂停，计时损失上界最多1.05秒；4任务/5记录复杂迁移25项通过；真实IPC写冲突报错与重试通过。
- 没有使用Computer Use、模拟鼠标键盘或用户真实数据库；构建安装包但未替用户运行安装器。

详情：`docs/development/2026-11-26-native-business-result.md`。
补充故障与迁移证据：`docs/development/2026-11-26-durability-verification.md`。

## 项目资料

- `docs/PRD.md`：已确认需求，v1.3补充任务栏最小化、拖动范围、已选提示音与应用时区。
- `DESIGN.md`：当前中性浅深主题、居中计时与左侧任务栏规范；早期资料仅作历史参考。
- `docs/development/progress.md`：当前进度与剩余检查。
