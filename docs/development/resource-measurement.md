# Windows 资源采样

先自行启动 **Tauri release**，最小化主窗口、只显示悬浮窗并保持计时，再从任务管理器或 `Get-Process` 确认应用根进程 PID。主窗口的“×”会退出整个应用，不用于此场景。采样器不启动或终止进程，也不修改系统配置。浏览器开发预览不能作为桌面性能验收。

```powershell
.\scripts\measure-resources.ps1 -RootProcessId 12345

# 8 小时采样；先把 12345 替换为应用根 PID。
.\scripts\measure-resources.ps1 -RootProcessId 12345 -DurationSeconds 28800
```

参数：`RootProcessId` 必填；`DurationSeconds` 默认 60；`IntervalSeconds` 默认 1；`WarmupSeconds` 默认 5。`OutputDirectory` 默认项目内 `artifacts/performance/<时间戳>-<PID>`，可指定其他目录。相同目录中已有输出文件时拒绝覆盖，不删除任何文件。兼容 Windows PowerShell 5.1，无需 PowerShell 7。

每次通过 `Win32_Process` 的父子关系递归找根进程及后代，包含这棵树中的 WebView2 进程；**不会按名称把系统其他 WebView2 进程计入**。PID 与创建时间共同识别进程，已发现的后代在父进程退出后仍保留；根进程退出或 PID 被复用时结束，并记录原因。轮询无法发现两次快照之间完整启动又退出的进程；进程列表与性能计数器也不是原子快照。

口径与门槛：

- **私有工作集**取 `Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`，对组内进程求和。完整样本的峰值须 **≤30 MiB（31,457,280 字节）**。不使用 `PrivateMemorySize64` 替代。
- **CPU** 取每个进程 `TotalProcessorTime` 差值：`100 × CPU 秒数之和 ÷ 实际间隔秒数 ÷ 整机逻辑处理器数`，整机满载为 100%。按有效间隔时长加权的平均值须 **<0.5%**。首个样本仅建立基线；退出进程无法读取末次 CPU、新进程无法建立可靠基线等情况使该间隔不完整，不用 0 补齐。
- 同时报完整工作集 `WorkingSet` 和 `PrivateBytes`。完整工作集的共享页可能在多个进程中重复计数，合计不是物理内存去重值；Private Bytes 是私有提交内存，不等于常驻私有工作集。内存均值是完整采样点的算术平均，CPU 均值按时间加权。

输出 `samples.csv`（组内合计、完整性与备注）、`process-samples.csv`（逐进程原始指标）与 `summary.json`（环境、实际进程组、峰值/平均、阈值与结束原因）。缺失计数时完整合计留空，`AvailableWorkingSetPrivateBytes` 仅保留已读部分。存在不完整样本时，`ObservedThresholdsPassed` 为 `null`；汇总中的均值/峰值仅来自可用的完整样本。

`LessThanEightHours` 明确标记不足 8 小时。脚本始终把场景核对留给人工：短时满足阈值、前端构建成功或 smoke 成功均不代表 8 小时验收通过。需核对 release、仅悬浮窗、完整数据、阈值及连续 8 小时运行，再作验收结论。

可在单独 PowerShell 窗口对该窗口自身做约 3 秒 **脚本 smoke**（会包含采样器开销，完全不代表应用性能）：

```powershell
.\scripts\measure-resources.ps1 -RootProcessId $PID -DurationSeconds 3 -WarmupSeconds 0 -OutputDirectory .\artifacts\performance\smoke-manual
```
