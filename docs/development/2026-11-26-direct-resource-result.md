# 已打开应用的直接资源采样

按用户要求，直接读取已打开的桌面应用及其 WebView2 子进程的资源计数；没有使用 Computer Use，没有点击、切换窗口或改变任务状态，也没有启动另一份应用。

## 结果

- 采样时长：60.574 秒，61 个内存样本、60 个 CPU 区间，数据完整。
- 范围：应用根进程 PID 15768，以及递归发现的 6 个 WebView2 子进程。
- 合计私有工作集：平均 69.1948 MiB，峰值 69.1992 MiB。
- 整机口径平均 CPU：计数器记录为 0.0000%；本次区间未测到可分辨的 CPU 增量，不表示任何状态下都不消耗 CPU。
- 内存峰值超过 30 MiB，当前观察结果未达到资源门槛。

窗口标题为“每日工作计时器 · 悬浮窗”。本轮保留应用当前状态，未检查任务是否正在计时，因此只代表当前打开状态，不能作为运行计时或 8 小时稳定性验收。PRD 中的指标和验收前置条件保持不变。

## 可复核证据

- Release 可执行文件：`F:\DevTools\cargo-targets\daily-work-timer\release\daily-work-timer.exe`
- SHA256：`C9EE2578EBF5476D0057ACB26991DE1D6E655165D6F928C740EEAB2B160150CC`
- 原始证据目录：`artifacts/performance/direct-open-app-20261126-101450-15768/`，包括 `summary.json`、CSV 与 `run-info.json`。
- 命令：`scripts/measure-resources.ps1 -RootProcessId 15768 -DurationSeconds 60 -WarmupSeconds 0 -IntervalSeconds 1 -OutputDirectory <证据目录>`。

资源采样本身不需要点按。此前点按用于检查窗口恢复、模式切换和草稿保留等功能行为，与读取内存、CPU 是不同的验证工作。
