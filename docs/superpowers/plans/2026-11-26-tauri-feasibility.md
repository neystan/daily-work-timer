# Tauri 桌面资源可行性 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 将现有界面接入最小 Tauri 2 桌面壳，验证真实双窗口、置顶、拖动及 release 资源占用，再决定是否进入完整 Rust 业务开发。

**Architecture:** 保留已验收的 Svelte/Vite 双入口。原型只接入原生窗口能力与 Rust IPC，仍明确区分浏览器预览模型与正式 Rust 权威计时；在资源门槛通过前不声称正式计时、文件存储或8小时验收已完成。

**Tech Stack:** Tauri 2、Rust MSVC target、Svelte 5、TypeScript、Vite、Windows PowerShell 资源采样。

**Spec:** `docs/PRD.md` 第10章；`.interface-design/system.md`。

## Global Constraints

- 全部应用关联进程私有工作集合计 ≤30 MB，平均 CPU <0.5%，整机总算力为100%。
- 不把安装包体积当内存；不漏掉 WebView2 子进程，不统计其他应用的 WebView2。
- 超标先返回方案／目标讨论，不继续完整开发，不擅自放宽指标。
- 完成标记与计时独立，保持现有已确认界面；原生置顶、打开窗口的能力按Tauri实现。
- 官方 Windows 路线使用 MSVC；机器当前没有 Rust、MSVC 或 Windows SDK。
- 微软 Build Tools 首次安装需要管理员授权；不绕过 UAC。

## Review Focus

- 浏览器地址仍可预览，不因Tauri桥接而破坏现有界面。
- 小窗不加载历史/编辑视图；本机置顶是实际窗口能力而非只改图标。
- 主窗口关闭退出整个程序；最小化继续，悬浮窗可恢复主窗口。
- 采样区分私有工作集、私有提交量和共享页，输出数据和进程范围。
- 未安装工具或尚未编译的源码不得报告为可运行桌面应用，短测不得报告为8小时达标。

## Task 1: 开发环境与具体安装步骤

- [x] 查证现有Rust/MSVC/SDK、WebView2与管理员状态。
- [x] 准备官方安装器、校验来源、记录最小工作负载。
- [x] 获得用户对开发工具安装的明确同意；UAC由用户手动确认。
- [x] 验证 cargo、rustc、MSVC linker 与 Windows SDK 可用（SDK位置另在修正）。

## Task 2: 最小桌面壳与窗口桥接

**Files:** `src-tauri/`、`src/lib/native.ts`、`package.json`、主窗口和悬浮入口。

- [x] 加入Tauri配置、Rust启动与原生窗口commands，限制为本地界面能力。
- [x] 接入open_timer/open_main/set_pinned，浏览器保留现有fallback。
- [x] 编译release并验证真实窗口行为，明确原型业务边界。

## Task 3: 资源采样与可行性门槛

**Files:** `scripts/measure-resources.ps1`、`docs/development/resource-measurement.md`。

- [x] 实现只读根进程树采样，记录CSV与JSON。
- [x] 验证脚本短时smoke，明确不是产品性能数据。
- [ ] 在release最小原型上测正常双窗／仅悬浮状态，记录实际环境与全部进程。
- [ ] 指标达标才规划完整Rust计时与存储；未达标提交实测和具体取舍。

## 执行记录

- 2026-11-26：沿用用户已查看的界面，保存项目视觉规范；继续在 codex/interface-design 分支工作。
- 当前无初始Git提交，保留目录中的PRD与界面资料，不为本次原型强制创建worktree。
- 现成 MinGW GCC 8.1 不替代Tauri官方MSVC路线；WebView2 158.0.4370.33已可用。
- 首次release成功；无界面操作的悬浮计时基线峰值129.63 MiB、平均CPU0.0483%，内存未达标。
- 用户选择保持指标、优化Tauri再复测；实验见 `docs/development/2026-11-26-resource-optimization.md`。
