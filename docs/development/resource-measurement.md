# Windows 资源采样

采样器可以直接读取已打开的 **Tauri Release**，不需要点击界面或 Computer Use。先从任务管理器或 `Get-Process` 确认应用根进程 PID，并记录采样场景：主界面或小窗、运行或暂停、前台或后台。采样器保留当前状态，不启动或终止进程，不替用户确认计时状态，也不修改系统配置。浏览器开发预览与桌面 Release 的资源结果应分别记录。

如需比较小窗正在计时的场景，先由用户通过“桌面小窗”切换并开始计时，再采样。当前主界面与小窗复用一个原生窗口，最小化不会自动切成小窗；主窗口的“×”会退出整个应用。

用户已接受当前内存占用，30 MiB 不再是开发或发布硬性门槛，也未设定新的数值上限。仍关注低 CPU 和长期无持续资源增长；本页提供采样方法，不表示已经完成 8 小时或其他暂缓的检查。

```powershell
.\scripts\measure-resources.ps1 -RootProcessId 12345

# 8 小时采样；先把 12345 替换为应用根 PID。
.\scripts\measure-resources.ps1 -RootProcessId 12345 -DurationSeconds 28800
```

参数以 `scripts/measure-resources.ps1` 为准：`RootProcessId` 必填；`DurationSeconds` 默认 60 秒；`IntervalSeconds` 默认 1 秒；`WarmupSeconds` 默认 5 秒。`OutputDirectory` 默认项目内 `artifacts/performance/<时间戳>-<PID>`，可指定其他目录；显式相对路径按当前 PowerShell 工作目录解析。相同目录中已有输出文件时拒绝覆盖，不删除任何文件。兼容 Windows PowerShell 5.1，无需 PowerShell 7。

该只读采样器的输出规则与 `test-paths.ps1` 管理的隔离探针目录不同：它不使用 `DAILY_TIMER_TEST_ROOT` 或 `-TestRoot`。探针测试目录的规则见 [programmatic-testing.md](./programmatic-testing.md)。

每次通过 `Win32_Process` 的父子关系递归找根进程及后代，包含这棵树中的 WebView2 进程；**不会按名称把系统其他 WebView2 进程计入**。PID 与创建时间共同识别进程，已发现的后代在父进程退出后仍保留；根进程退出或 PID 被复用时结束，并记录原因。轮询无法发现两次快照之间完整启动又退出的进程；进程列表与性能计数器也不是原子快照。

当前统计口径：

- **私有工作集**取 `Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate`，对组内进程求和，报告完整样本的峰值与均值。不使用 `PrivateMemorySize64` 替代；不以已取消的 30 MiB 门槛阻塞当前开发或发布。
- **CPU** 取每个进程 `TotalProcessorTime` 差值：`100 × CPU 秒数之和 ÷ 实际间隔秒数 ÷ 整机逻辑处理器数`，整机满载为 100%。按有效间隔时长加权的平均值须 **<0.5%**。首个样本仅建立基线；退出进程无法读取末次 CPU、新进程无法建立可靠基线等情况使该间隔不完整，不用 0 补齐。
- 同时报完整工作集 `WorkingSet` 和 `PrivateBytes`。完整工作集的共享页可能在多个进程中重复计数，合计不是物理内存去重值；Private Bytes 是私有提交内存，不等于常驻私有工作集。内存均值是完整采样点的算术平均，CPU 均值按时间加权。

输出 `samples.csv`（组内合计、完整性与备注）、`process-samples.csv`（逐进程原始指标）与 `summary.json`（环境、实际进程组、峰值/平均、阈值与结束原因）。缺失计数时完整合计留空，`AvailableWorkingSetPrivateBytes` 仅保留已读部分。存在不完整样本时，`ObservedThresholdsPassed` 为 `null`；汇总中的均值/峰值仅来自可用的完整样本。

脚本仍保留早期的 `WorkingSetPrivatePeakMaximumBytes=30 MiB`、CPU `<0.5%` 和 8 小时比较字段。`ObservedThresholdsPassed` 是这些历史阈值的联合计算结果，不是当前版本的发布结论；本次只同步文档，没有修改采样脚本或补做性能测试。应结合实际场景、数据完整性、内存趋势与 CPU 指标说明结果。

`LessThanEightHours` 明确标记不足 8 小时，`EightHoursObserved` 只说明实际观察时长。60 秒采样、前端构建成功或 smoke 成功均不代表 8 小时稳定性通过；完整结论还需核对 Release、具体场景、关联进程和连续运行数据。该长期检查仍按用户决定暂缓。

可在单独 PowerShell 窗口对该窗口自身做约 3 秒 **脚本 smoke**（会包含采样器开销，完全不代表应用性能）：

```powershell
.\scripts\measure-resources.ps1 -RootProcessId $PID -DurationSeconds 3 -WarmupSeconds 0 -OutputDirectory .\artifacts\performance\smoke-manual
```
