# 不使用桌面输入的检查

本文介绍可按需要运行的隔离脚本，不表示这些场景已经在当前版本全部重测。长时间运行、真实系统休眠和安装／升级／卸载等检查仍按用户决定暂缓。

资源测量可以直接读取已打开的应用，不需要点按或 Computer Use：

```powershell
.\scripts\measure-resources.ps1 -RootProcessId <应用PID> -DurationSeconds 60 -WarmupSeconds 0
```

它保留应用当前状态，不负责确认是否正在计时。具体统计口径见 `resource-measurement.md`。

## 隔离的前后对比

需要比较两版正在计时的相同场景时，使用专用 `resource-probe.exe`。它与普通应用共用界面和窗口实现，但使用独立 WebView2 数据目录、纯内存演示任务，不读取或写入用户预览存储。

```powershell
npm run build
cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,internal-probes --bin resource-probe
.\scripts\test-desktop.ps1 -DurationSeconds 60 -WarmupSeconds 10
```

测试脚本启动自己的可见、不可聚焦窗口。准备阶段直接调用窗口接口检查主界面/小窗切换、最大化后最小化再恢复、普通尺寸恢复和计时连续性；不发送鼠标或键盘输入。确认小窗可见且正在计时后，预热再采样。采样期间没有界面切换或前端检查轮询，结束后检查计时仍连续并自然退出。

测试目录和探针路径按下一节的统一规则解析。`test-result.json` 汇总窗口检查、计时连续性、资源完整性和内存／CPU 结果，并记录原先已运行的普通应用是否仍是同一进程。退出码 `2` 表示脚本记录的资源阈值未通过，`3` 表示资源数据不完整；其他失败须查看错误字段和日志。脚本中保留的历史 30 MiB 比较不再是当前开发或发布硬性门槛，当前内存已获接受；60 秒检查也不代表 8 小时验收。

对比前先复制旧 `resource-probe.exe` 到独立目录并记录哈希，文件名仍须为 `resource-probe.exe`。使用 `-ProbeExecutable` 分别指定两版，保持预热、时长和场景一致。不要把运行状态未确认的旧采样当作同场景基线。

普通应用没有启用探针标记，拒绝探针报告命令；探针只检查自己的窗口和数据。运行中的普通应用不必关闭。

## 测试输出和二进制位置

`test-desktop.ps1`、`test-window-smoke.ps1`、`test-business.ps1` 和 `test-durability.ps1` 共用 `scripts/test-paths.ps1`，不把 F 盘当作仓库默认位置。

测试根目录按以下优先级选择：

1. 脚本参数 `-TestRoot`。
2. 当前环境变量 `DAILY_TIMER_TEST_ROOT`。
3. 系统临时目录下的 `DailyWorkTimerTests`。

`-OutputDirectory` 可显式指定输出目录；未指定时，在测试根下创建带时间和随机标识的新目录。路径必须通过隔离校验，既有目录不会覆盖或清理。故障恢复脚本进一步要求输出为测试根下的新子目录。历史报告中的 F 盘路径属于当时本机配置。

探针程序优先使用 `-ProbeExecutable`。未指定时，依次采用绝对 `CARGO_TARGET_DIR` 或项目下 `src-tauri/target`，并在设置了 `CARGO_BUILD_TARGET` 时补入对应目标子目录，最后查找 `release/<探针名>.exe`。显式 `cargo --target` 或 Cargo 配置文件产生的其他目录，可直接通过 `-ProbeExecutable` 指定；不要依赖脚本猜测。相对参数按项目目录解析，`CARGO_TARGET_DIR` 自定义值须为绝对路径。

```powershell
# 采用已有标准环境下的 Cargo 输出，并把测试结果放入自己选择的新目录
.\scripts\test-desktop.ps1 -TestRoot "<绝对测试根目录>" -DurationSeconds 60
# 对比独立保存的旧程序时显式指定对应探针
.\scripts\test-desktop.ps1 -ProbeExecutable "<绝对路径>\resource-probe.exe" -TestRoot "<绝对测试根目录>"
```

## 只启动小窗的诊断

```powershell
.\scripts\test-desktop.ps1 -Minimal -DurationSeconds 60 -WarmupSeconds 10
```

此模式直接从小窗开始，保留 Svelte 计时组件和演示计时数据，从未加载主界面，也不进行主界面切换／最大化检查。结果标记 `MinimalDiagnostic=true`、`FunctionalAcceptanceEligible=false`。它用于判断主界面加载及切换带来的开销，不能代替完整应用或 8 小时验收，也不能当作空白 WebView 的固定内存下限。

原资源探针仍保留早期 `344×176` 等窗口规格断言；当前产品小窗已经按时间文字、悬停和拉伸自适应。旧固定尺寸不是当前界面要求。若诊断因这些规格失配失败，应先核对探针与所测版本，不能直接据此认定产品功能退化；在夹具与当前行为对齐前，不把该探针作为新版本窗口或动画流畅度验收结论。本次文档同步未修改或运行这些探针。

编译与启动探针必须顺序执行，先确认Cargo退出码0，再启动exe；Windows会锁住正在运行的exe。若准备下一版对比，先把已完成的exe复制到独立版本目录，避免构建输出被旧测试锁住。

## 正式数据路径与故障验证

`business-probe`使用独立SQLite和WebView2目录，通过真实前端/Tauri通信验证计时、关闭保存和导入导出，并用另一SQLite连接的写锁验证保存失败及重试。`durability-probe`复用正式Rust业务库，由脚本核对PID、创建时间和路径后强制终止自己的计时子进程，再另启恢复；另测多任务、多片段、历史版本及同ID冲突的数据迁移。

```powershell
npm run build
cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,internal-probes --bin business-probe --bin durability-probe
npm run desktop:test-business
npm run desktop:test-durability
node scripts/verify-durability-result.mjs "<durability测试输出目录>"
```

输出遵循上述测试根目录规则；没有界面输入或用户数据库操作。构建完成后才运行，durability 脚本复制已完成的 exe 再启动。故障注入覆盖写冲突，不能据此宣称实际磁盘写满或物理断电已验证。结果与范围见 `2026-11-26-durability-verification.md`，其中路径和旧版文件规格仅描述当时测试。

窗口行为修改后可只做原生窗口回归，不附带资源门槛或长时间采样：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-window-smoke.ps1
```

脚本复制已完成的 `resource-probe.exe` 至独立测试目录，通过窗口 API 检查普通尺寸主窗口、最大化主窗口和小窗的最小化／恢复，以及单窗口身份与计时连续性。只操作自己创建的测试窗口，不发送鼠标键盘输入；该脚本复用资源探针，也受上述历史规格断言限制，结果不代表物理点击任务栏、拖动或过渡流畅度已实测。

浏览器界面检查已纳入 `npm run test:ui`：它使用独立浏览器配置与演示数据加载真实前端组件，不启动桌面 exe，也不替代上述原生通信或系统行为检查。运行入口及参数见仓库 README 和 `npm run test:ui -- --help`。
