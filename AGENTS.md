# 前端设计约束

- 任何界面设计、实现、重设计或审查开始前，必须阅读并遵循根目录 [DESIGN.md](./DESIGN.md)。其中包含深浅主题、设置切换、精简文案、布局与视觉验收要求。
- 使用 Impeccable（`$impeccable`）辅助界面设计与审查；技能默认风格不得覆盖 `DESIGN.md` 和用户最新明确要求。
- `.interface-design/system.md` 与早期界面设计资料仅作历史参考，冲突时以 `DESIGN.md` 为准；不得沿用已被用户否定的暖黄背景与冗余说明。
- 遵循 Tauri 2 + Svelte 5 + TypeScript + Vite 与组件 CSS 的现有技术路线；文档要求和功能已经实现的状态应明确区分，不能只改文档就宣称界面功能完成。

# 项目协作规范

- 每完成一次小而完整的修改，就在本地创建一次 Git commit。提交只包含本次修改，不夹带用户已有的无关改动。
- 用户对某个提交的实现不满意并要求修改时，Agent 应在修复并完成必要验证后，将同一需求的修复内容合并回原提交，同时更新提交说明，保持该需求对应一个完整提交，不另行追加修复提交。若原提交已经推送，改写远端历史须另获用户明确授权。
- 本地提交后等待用户明确同意，才可推送到 `origin` 的指定分支。一次推送授权只适用于当次已说明的改动，不代表后续提交可以自动推送。
- 提交标题采用 `类型(范围): 简洁中文说明`，例如 `fix(desktop): 修复源码开发模式下的快捷键循环依赖`。根据实际改动选择 fix、feat、perf、docs 等类型。
- 提交描述用通俗中文分段说明：原来存在什么问题、现在如何处理、关键行为和边界、实际验证结果，以及尚未验证的部分。详细程度与改动规模相称，不堆砌术语，不把未执行的检查写成已通过。
- 完整提交描述仍按上述要求分段说明；只有“代码变化情况”用一句话统计，格式为“产品代码新增 N 行、删除 N 行；测试及夹具新增 N 行、删除 N 行；文档新增 N 行、删除 N 行；总计新增 N 行、删除 N 行”。零改动写 0，不必列文件数，不在提交描述中提及本地未提交内容。
- 每一个新增函数或方法，都必须附带简洁中文注释，说明用途；必要时解释关键约束或设计原因。注释放在定义附近，避免逐行复述代码。

# 本地检查与 CI 约定

- CI 配置保存在 `.github/workflows/ci.yml`，推送到远端 `main` 后自动运行，也支持 GitHub Actions 手动触发。允许直接推送 `main`，不要求为了 CI 创建 PR；推送前仍须得到用户对本次改动的明确授权。
- CI 使用 GitHub 托管的 Windows 环境；Node.js 版本读取 `.node-version` 并满足 `package.json` 的 `engines.node`，Rust 版本读取 `src-tauri/Cargo.toml` 的 `package.rust-version`。不得写入开发者本机盘符、用户名、工具链目录或真实数据路径。
- CI 固定执行：`npm ci`、`npm run check`、`npm test`、`powershell -NoProfile -ExecutionPolicy Bypass -File tests/test-paths.test.ps1`、`npm run build`、`npm run desktop:doctor`、`cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`、`cargo check --locked --manifest-path src-tauri/Cargo.toml --bin daily-work-timer`。工作流负责调度，业务断言保留在测试文件中；新增功能通常补充已有测试，不必增加流水线步骤。
- CI 仅做自动检查和编译检查，不发布安装包、不做 CD，不自动运行桌面交互、性能或长时间耐久验收；CI 通过不能表述为这些项目也已通过。Rust `cargo check` 不等于 Release 构建或安装包验证。

## 本地提交前的检查范围

- 普通功能修改默认运行 `npm run check` 和 `npm test`。涉及 Rust 计时、存储、导入导出等逻辑时，另运行 `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib`；涉及桌面入口、原生依赖或编译配置时，再运行对应的 `cargo check --locked --manifest-path src-tauri/Cargo.toml --bin daily-work-timer`。
- 修改前端构建配置、依赖或较大范围前端代码时，另运行 `npm run build`；变更 npm 依赖或锁文件时验证 `npm ci`。若开发服务正在使用 `node_modules`，应在隔离目录验证干净安装，避免打断开发会话。
- 修改测试路径工具或相关 PowerShell 脚本时，运行 `powershell -NoProfile -ExecutionPolicy Bypass -File tests/test-paths.test.ps1`；修改工作流时，用 actionlint 等工具检查语法和表达式，并执行本次涉及的本地命令。
- 仅文档修改检查文字、链接与 `git diff --check`，不要求运行应用测试。仅样式修改至少运行 `npm run check`，确认所改界面的效果；纯样式不要求重跑无关业务测试。
- 本地检查按改动范围选择，不以配置了 CI 为由跳过必要验证，也不无关地重复完整桌面验收。所有涉及持久化的测试必须使用隔离夹具或临时数据库，不读写用户正在使用的数据。
- 每次交付说明实际通过的检查、未执行的检查及交给 CI 的检查；未运行不能写成通过。提交前检查差异范围，不提交本机配置、数据库、密钥或生成产物。

## CI 失败与维护

- 推送成功和 CI 成功是两件事。获准推送后，检查对应提交的 Actions 结果；失败不会撤回已推送的提交，尚未完成的运行也不能报告为通过。
- 失败时先读具体步骤日志，区分产品缺陷、测试预期过时、环境配置问题和临时网络故障，再复现相关命令、做最小修复并验证；不得为了变绿删除有效断言、跳过必要测试或设置 `continue-on-error` 掩盖失败。
- 修复遵守项目原有提交规范。未推送的同一需求修复合并回原提交；已推送提交不得擅自改写远端历史，修复后的推送也须重新获得授权。
- 新增或修改可测试业务行为时同步维护相应回归用例；纯文案、样式等低风险改动不为凑数量增加测试。依赖变更同步维护锁文件，CI 使用锁定依赖，缓存只能提速，缺失缓存时仍应能运行。
- 工作流 Action 固定到完整提交 SHA，并标注对应主版本；升级时核对来源及兼容性。保持最小权限和超时限制，不因常规维护添加发布权限、签名密钥或自动部署。
