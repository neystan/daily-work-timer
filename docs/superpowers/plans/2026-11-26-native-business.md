# 正式计时与本地保存实现计划

> **For agentic workers:** 使用当前会话内协作实施；按模块验证，完成后独立审查。既有PRD和用户继续开发的授权已明确，不重复申请设计或执行许可。

**Goal:** 让现有桌面界面通过Rust计时及SQLite真实保存，完成任务、记录、退出恢复和文件迁移闭环。

**Architecture:** Rust串行后台维护唯一计时会话，实际片段按[start,end)保存；SQLite使用事务及DELETE日志模式，历史按界面需要读取。Svelte桌面适配器发送命令、接收带revision的快照并仅投影数字；浏览器与原资源探针继续使用独立预览数据。窗口与框架保持现有方案。

**Tech Stack:** Tauri 2、Svelte 5、TypeScript、chrono、rusqlite bundled SQLite、UUID；Rust原生文件对话框插件。

**Spec:** `docs/PRD.md` v1.2。

## Global Constraints

- 当前内存占用已接受，30 MiB不再阻塞；CPU<0.5%与长期无持续增长仍需最终检查。
- 同时仅一个任务运行；完成只做标记。暂停继续同RecordID，切换后返回新RecordID。
- 实际片段剔除暂停时间；本机时区按日/周/自定义分钟/永久安排分摊，历史目标保留。
- 操作成功前持久化；运行中保存间隔2秒，目标普通意外终止损失不超过5秒。恢复暂停、不补计离线时间。
- 新正式数据库与原预览存储分开，不自动把演示数据作为用户记录导入。
- 工具链、编译缓存与候选程序继续使用F盘；不终止现有旧桌面原型。

## 接口约定

`src-tauri/src/business/mod.rs` 导出：

```rust
pub struct Backend;
impl Backend {
    pub fn open(path: &std::path::Path) -> Result<Self, String>;
    pub fn snapshot(&mut self, include_history: bool) -> Result<Snapshot, String>;
    pub fn command(&mut self, action: Action, include_history: bool) -> Result<Snapshot, String>;
    pub fn checkpoint(&mut self) -> Result<bool, String>;
    pub fn shutdown(&mut self) -> Result<(), String>;
    pub fn export_to(&mut self, path: &std::path::Path) -> Result<(), String>;
    pub fn import_from(&mut self, path: &std::path::Path) -> Result<ImportReport, String>;
}
```

`Snapshot` JSON camelCase：`{state, preferences, updatedAt, revision, todaySeconds, dataFile, historyLoaded}`。state沿用现有Task/StudyRecord视图字段；records在includeHistory=false时仅包含当前待续记录，true时读取完整历史。`updatedAt`为快照对应UTC毫秒；`revision`严格递增。新增`todaySeconds`是后端按实际片段分摊后的今日合计。Task.elapsedSeconds表示当前周期，不是全历史总计。

`Action`内部标签`type`，camelCase：`select{id}`、`toggle{id?:string}`、`complete{id}`、`saveTask{draft,id?}`、`removeTask{id}`、`saveRecord{draft,id?}`、`removeRecord{id}`、`reorder{source,target}`、`preferences{patch:{soundEnabled?,pinned?}}`。draft沿用前端现有字段。非法操作返回错误，不部分提交。

Tauri命令：`backend_snapshot(includeHistory)`、`backend_command(action,includeHistory)`、`backend_export()`、`backend_import()`；事件`backend-state-changed`仅通知revision，前端按当前history需求读取。导入返回`{tasks,records,skipped}`，对话框取消返回null。运行中导出不暂停，数据库备份到独立临时文件后替换目标，失败保留旧导出。

## Tasks

- [x] **1. Rust领域与存储**：新增`src-tauri/src/business/`，覆盖任务/安排版本、记录/片段、周期求交、会话切换、保存恢复与事务导入导出。先运行失败的行为测试，再实现，执行`node scripts/desktop.mjs cargo test --manifest-path src-tauri/Cargo.toml --lib`。重点测试跨午夜且含暂停、自定义分钟、重复导入、损坏文件无部分提交、恢复不补计离线、改目标保留历史。
- [x] **2. 桌面前端适配**：新增`src/lib/native-business.ts`，分离正式模式和预览模式；所有操作异步等待后台成功后更新快照，阻止初始化时用默认偏好覆盖数据库，拒绝过期revision。历史仅在可见记录页请求，隐藏后释放历史数组；补齐今日汇总、异步表单错误、数据位置及原生导入导出。Node行为测试验证事件/初始快照竞态、失败不伪报成功和历史加载释放；`npm run check && npm test && npm run build`。
- [x] **3. Tauri接入与系统事件**：在`lib.rs`接入Backend、命令ACL、2秒检查点、关闭前暂停保存、休眠暂停及唤醒保持暂停、单实例。探针保持独立预览，普通应用使用独立正式数据文件。对话框不持有数据库锁，保存失败不退出。构建候选到F盘，保留旧进程。
- [x] **4. 集成验证与交付记录**：独立临时数据库验证真实开始/暂停/重开、导入导出及周期边界，检查Tauri编译与前端契约；独立只读审查错误处理和保存顺序。更新README/进度，明确尚未完成的8小时检查或安装包工作。

## Review Focus

- 任务编辑期间运行态变化：周期/运行记录修改必须再次由后端检查。
- 数据库损坏、版本不支持和写入失败：不偷偷创建空库，不把未落盘操作显示成功，不退出丢数据。
- 切换界面/订阅与初始化竞争：监听先于快照、revision拒绝倒退、每次仅一个历史加载请求生效。
- 自然日、周、夏令时和自定义边界：半开区间，不重复或遗漏暂停片段，不改历史目标。
- 多实例及退出/休眠：不同时写同一计时状态；关闭、系统休眠和异常重启不能计入离线时间。

## 执行记录

- 已检查当前分支`codex/interface-design`；仓库无初始commit、现有文件均未跟踪。继续已授权的当前功能分支，不为创建worktree而擅自打包提交既有全部内容。
- 当前用户已确认PRD/框架/现内存并同意继续；实现选择SQLite以满足历史按需读取、事务和单文件迁移，属于PRD允许的实现决策。
