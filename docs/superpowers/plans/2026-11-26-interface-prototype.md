# 每日工作计时器界面原型 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付可点击、可视觉验证的 Svelte 桌面主窗口与悬浮窗界面。

**Architecture:** 两个独立 Vite 入口，共享类型、时间显示与少量 CSS token。预览数据和交互与未来 Rust 权威状态隔离；本轮不把浏览器计时当成正式后台，不声称通过 Tauri 性能验收。

**Tech Stack:** Svelte 5、TypeScript、Vite、组件 CSS、按需 Lucide 图标。

**Spec:** `docs/PRD.md` v1.1；`docs/design/interface-brief.md`。

## Global Constraints

- 完成标记与计时完全独立；同时仅一个任务运行。
- 暂停续记、切换任务封存旧记录；不增加独立结束按钮。
- 主窗口与悬浮窗使用独立入口；悬浮入口不加载历史和编辑表单。
- 不引入大型组件库、全局状态框架、网络字体、装饰图表。
- Windows 11 x64；正式框架 Tauri 2、Rust，本轮为接入前界面原型。
- 保留全部关联进程私有工作集合计 ≤30 MB、平均 CPU <0.5% 的待验证目标。

## Review Focus

- 标记当前计时任务完成，计时按钮与运行状态不改变。
- 切换任务只保留一个运行任务；单纯选中任务不自动开始。
- 中文长任务名称、超时数字和窄窗口不覆盖暂停入口。
- 弹窗 Escape 关闭、焦点返回，控件有可见键盘焦点。
- 演示数据、浏览器预览与未接入的 Rust 存储边界在交付说明中明确。

## Task 1: 界面基础与预览数据

**Files:** `package.json`、`vite.config.ts`、`tsconfig.json`、`src/lib/types.ts`、`src/lib/preview-model.ts`、`tests/preview-model.test.ts`。

- [x] 建立两个入口和类型契约。
- [x] 先验证完成标记不影响运行、暂停不累计、切换只运行一项的失败用例，再实现最小预览状态模型。
- [x] 使用 Node 内置测试运行器验证模型，不为纯视觉样式写镜像测试。

## Task 2: 主窗口与辅助界面

**Files:** `src/App.svelte`、`src/styles.css`、`src/components/Button.svelte`、`src/components/TaskEditor.svelte`、`src/components/HistoryView.svelte`、`src/components/SettingsView.svelte`。

- [x] 根据设计 brief 明确每个组件焦点、配色、层次、字阶与间距，再实现。
- [x] 主窗口使用顶部导航、任务账页和右侧计时区，完成标记与开始/暂停分开。
- [x] 实现新建/编辑、补记、删除确认、历史和设置的预览交互。
- [x] 校验空状态、错误提示、弹窗焦点及长内容。

## Task 3: 悬浮窗与视觉验收

**Files:** `timer.html`、`src/timer.ts`、`src/TimerPreview.svelte`、`src/components/TimerWidget.svelte`、`README.md`。

- [x] 悬浮窗仅加载精简组件；显示任务、剩余/超时、暂停和置顶入口。
- [x] 运行 `npm run check`、`npm test`、`npm run build`。
- [x] 用本地浏览器检查主窗口、悬浮窗、编辑弹窗、窄窗口和空状态，并保存截图。
- [x] 独立审阅规则一致性，交付源码、预览入口和准确的实现边界。

## 执行记录

- 仓库只有 PRD，尚无 Git 提交或现有 UI；不创建依赖基准提交的 worktree，本轮保留当前目录中的资料。
- 用户已授权开始，并指定先设计界面；采用可逆的前端原型交付，不等待额外实施方式确认。
- 尚未找到 Rust 工具链；本轮不安装系统工具链，不把浏览器构建结果报告为桌面程序或性能验证结果。
- 最终检查：`npm run check` 为 0 错误 / 0 警告；`npm test` 为 24 / 24；`npm run build` 成功。
- 独立审阅的导入累计、格式与重复 ID、UTC 显示、有效期暂停、手工时长取整问题已修正并有回归测试；新增 9 项先失败后通过。
- 视觉检查已覆盖桌面主窗口、619px 初始窄窗口、分钟周期弹窗、历史、设置和主窗/悬浮窗暂停同步；390px viewport override 未生效，不宣称验证该尺寸。
- 最终浏览器检查：历史组合筛选显示空状态；清除筛选可恢复；任务更多菜单可打开编辑；Escape 关闭后焦点回到原更多入口；桌面截图已保存到本地 `artifacts/`。
