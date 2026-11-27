# 不使用桌面输入的检查

资源测量可以直接读取已打开的应用，不需要点按或 Computer Use：

```powershell
.\scripts\measure-resources.ps1 -RootProcessId <应用PID> -DurationSeconds 60 -WarmupSeconds 0
```

它保留应用当前状态，不负责确认是否正在计时。具体统计口径见 `resource-measurement.md`。

## 隔离的前后对比

需要比较两版正在计时的相同场景时，使用专用 `resource-probe.exe`。它与普通应用共用界面和窗口实现，但使用独立 WebView2 数据目录、纯内存演示任务，不读取或写入用户预览存储。

```powershell
npm run build
node scripts/desktop.mjs cargo build --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,internal-probes --bin resource-probe
.\scripts\test-desktop.ps1 -DurationSeconds 60 -WarmupSeconds 10
```

测试脚本启动自己的可见、不可聚焦窗口。准备阶段直接调用窗口接口检查主界面/小窗切换、最大化后最小化再恢复、普通尺寸恢复和计时连续性；不发送鼠标或键盘输入。确认小窗可见且正在计时后，预热再采样。采样期间没有界面切换或前端检查轮询，结束后检查计时仍连续并自然退出。

输出默认在 `F:\DevTools\ResourceTests\DailyTimer\` 下的全新目录。`test-result.json` 汇总窗口检查、计时连续性、资源完整性和内存/CPU结果，并记录原先已运行的普通应用是否仍是同一进程。退出码 `2` 表示资源门槛未通过，`3` 表示资源数据不完整；其他失败须查看错误字段和日志。60秒检查不代表8小时验收。

对比前先复制旧 `resource-probe.exe` 到独立目录并记录哈希，文件名仍须为 `resource-probe.exe`。使用 `-ProbeExecutable` 分别指定两版，保持预热、时长和场景一致。不要把运行状态未确认的旧采样当作同场景基线。

普通应用没有启用探针标记，拒绝探针报告命令；探针只检查自己的窗口和数据。运行中的普通应用不必关闭。

## 只启动小窗的诊断

```powershell
.\scripts\test-desktop.ps1 -Minimal -DurationSeconds 60 -WarmupSeconds 10
```

此模式首次创建即为344×176的小窗，保留真实Svelte计时组件和演示计时数据，从未加载主界面，也不进行主界面切换/最大化检查。结果标记 `MinimalDiagnostic=true`、`FunctionalAcceptanceEligible=false`。它用于判断主界面加载及切换带来的开销，不能代替完整应用或8小时验收，也不能当作空白WebView的固定内存下限。

编译与启动探针必须顺序执行，先确认Cargo退出码0，再启动exe；Windows会锁住正在运行的exe。若准备下一版对比，先把已完成的exe复制到独立版本目录，避免构建输出被旧测试锁住。

## 正式数据路径与故障验证

`business-probe`使用独立SQLite和WebView2目录，通过真实前端/Tauri通信验证计时、关闭保存和导入导出，并用另一SQLite连接的写锁验证保存失败及重试。`durability-probe`复用正式Rust业务库，由脚本核对PID、创建时间和路径后强制终止自己的计时子进程，再另启恢复；另测多任务、多片段、历史版本及同ID冲突的数据迁移。

```powershell
npm run build
node scripts/desktop.mjs cargo build --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,internal-probes --bin business-probe --bin durability-probe
npm run desktop:test-business
npm run desktop:test-durability
node scripts/verify-durability-result.mjs "<durability测试输出目录>"
```

全部输出在F盘新建的测试目录；没有界面输入或用户数据库操作。构建完成后才运行，durability脚本复制已完成的exe再启动。故障注入覆盖写冲突，不能据此宣称实际磁盘写满或物理断电已验证。结果与范围见`2026-11-26-durability-verification.md`。

窗口行为修改后可只做原生窗口回归，不附带资源门槛或长时间采样：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-window-smoke.ps1
```

脚本复制已完成的`resource-probe.exe`至独立测试目录，通过窗口API检查普通尺寸主窗口、最大化主窗口和小窗的最小化/恢复，以及单窗口身份与计时连续性。只操作自己创建的测试窗口，不发送鼠标键盘输入；该结果不代表物理点击任务栏或拖动已实测。
