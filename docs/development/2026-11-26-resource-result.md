# Tauri 2 首次 release 资源实测

## 结论

当前原型未达到 PRD 的内存门槛。完整 Rust 计时与存储开发暂缓。用户选择保持原指标，先优化Tauri并复测；PRD指标保持不变。

| 指标 | 实测 | PRD 门槛 | 结果 |
| --- | --- | --- | --- |
| 全部关联进程私有工作集平均 | 116.81 MiB | 记录参考，门槛按峰值 | — |
| 全部关联进程私有工作集峰值 | 118.65 MiB | ≤30 MiB | 未通过 |
| 平均 CPU，整机满载为100% | 1.080% | <0.5% | 未通过 |
| 实际采样时长 | 60.686 秒，61个内存样本、60个完整CPU区间 | 最终连续8小时 | 未完成长期验收 |

本次短测足以证明这一版本在本机场景下已超标；不能证明所有 Tauri 方案都无法优化，也不能推断另一框架必然达标。未进行强制工作集裁剪、遗漏子进程或修改统计口径。

## 无界面操作的补充基线

第一次测量期间有少量桌面自动化枚举；为了排查观察开销，同一未修改二进制又进行了60.703秒不操作界面的测量。全部样本完整，仍为8个关联进程。

| 指标 | 补测 |
| --- | --- |
| 私有工作集平均 / 峰值 | 129.31 / 129.63 MiB |
| 平均CPU | 0.0483% |
| 结论 | CPU短测低于门槛，内存仍超标；不代表8小时验收 |

输出：`artifacts/performance/release-floating-clean-baseline-20261126/`。此前CPU较高可能受自动化观察影响；不据首测认定应用有持续1.08% CPU开销。后续对比采样期间不操作或轮询界面。

## 场景与版本

- Windows 11 家庭版 x64，版本10.0.26300，16个逻辑处理器，约15.86 GiB物理内存。
- 已成功执行 `npm run desktop:build`，Rust release 优化构建，未运行Vite服务来提供该原生界面。
- 可执行文件：`F:\DevTools\cargo-targets\daily-work-timer\release\daily-work-timer.exe`，3,609,088字节。
- SHA256：`67602B4E7655EF430E05944A7FCCB48DC91015748FBDF7D9CA737539E9852B96`。
- Tauri 2.12.7、Wry 0.57.4、WebView2 Runtime 158.0.4370.33。
- 测量于2026-11-26 03:47:09至03:48:10（America/New_York）。主窗口最小化，悬浮窗显示倒计时并持续运行；主窗口WebView仍保留。
- 原生根PID6816，加7个WebView2关联进程，共8个进程。未计入浏览器预览、Node/Vite、SDK安装器或其他应用的WebView2。
- 使用原型演示任务；当前仍为TypeScript预览计时/存储，不是正式Rust业务。资源结果只适用于此构建与场景。

## 原始证据

输出目录：`artifacts/performance/release-floating-20261126/`（本地文件，已被Git忽略）。

- `summary.json`：环境、完整进程列表、指标及统计口径；`DataComplete=true`，`ObservedThresholdsPassed=false`。
- `samples.csv`：逐秒进程组合计。
- `process-samples.csv`：逐进程原始采样。

私有工作集来自CIM `WorkingSetPrivate`，按1 MiB=1,048,576字节换算。CPU由各进程CPU秒数增量求和，按实际时间和16个逻辑处理器归一。未将Private Bytes或含共享页的完整工作集冒充私有工作集。采样器始终保留 `NotAcceptedBySampler`，本报告补充了人工场景核对；没有修改原始JSON的验收字段。

## 下一步取舍

1. 保留Tauri与现有设计，做有边界的资源优化实验并重测，暂不进入完整业务开发；不保证可降至30 MiB。
2. 保持30 MiB硬限制，重新评估其他常用轻量框架，并用同一口径先测最小原型；Wails同样使用WebView，不能预先承诺达标。
3. 用户明确同意新的资源预算后，更新PRD再进入完整实现。未经同意不采用此路径。
