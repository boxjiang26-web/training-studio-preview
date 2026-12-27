# Bodywork · 训练工作台 V2 — 多 Agent 协作与工程规范（AGENTS.md）

本文件适用于在本工作区协作的所有本地 Agent（包括 **Antigravity**、**Codex** 等）。开始任何修改前，请先阅读本文件、`docs/architecture.md`、`docs/roadmap.md` 和对应任务单 `docs/tasks/*.md`。

## 1. 项目定位（V2）

- 项目名称：`training-studio`（Bodywork · 训练工作台），面向真实训练场馆的 **多场馆 SaaS + 独立双端（Web 教练端 + 微信原生小程序学员端）** 体育训练表现与习惯闭环平台。
- 运行环境：Node.js 24，Monorepo 单仓库结构（`shared/`、`server/`、`web-coach/`、`miniprogram/`、`tests/`），后端双数据库适配（本地 SQLite `server/server.mjs` + 云端 PostgreSQL `server/server-postgres.mjs`），Web 教练端 React 19 + TypeScript（`esbuild` 打包），学员端微信原生小程序（TypeScript + Canvas 2D）。
- 已明确裁撤项（严禁重新引入）：全部 AI 排课/副驾驶/训练记忆/DeepSeek 模型依赖、双向站内私信聊天系统、旧 Web 学员端与免登录 `trial` 试验模式。
- 个人偏好：所有新产生的文件、缓存、测试目录与工作副本优先放在 D 盘。

## 2. 多 Agent 分工与交接约定

通过 `docs/tasks/<task-name>.md` 书面交接，不依赖口头同步：

| 角色 | 负责 Agent | 核心职责 | 产出物 |
| :--- | :--- | :--- | :--- |
| **架构与规划 / 验收** | Antigravity | 需求对齐、Schema/API 契约、路线图、任务单拆分、集成验收与浏览器实测 | 更新 `docs/roadmap.md`、`docs/architecture.md`、新建 `docs/tasks/<name>.md` |
| **核心后端与工程实现** | Codex | Monorepo/数据层/鉴权/多租户隔离/事务/统计引擎/回归脚本、严格代码实现 | 代码改动 + `npm.cmd run typecheck` / `build` / `verify:all` 通过 |
| **前端双主题与小程序体验** | Antigravity / Codex 协同 | Apple 健康风浅/深双主题 UI、Canvas 2D 图表与战报长图、端到端交互验收 | `web-coach/`、`miniprogram/` + 实测记录 |

### 并行与隔离红线
- **方案总览前置审校门禁（强制）**：每次完成非微小任务的**方案总览**之后、**正式修改代码之前**，必须通过 `delegate_task` 委派 Codex **`gpt-6.3-astra`**（`reasoningEffort: "high"` 或 `"xhigh"`）执行对抗性方案审核与提问（查边界漏洞、竞态/同步隐患、多租户与双库风险、历史回归与更简替代方案），逐条回应并修订方案过审后方可开工；不得静默跳过或私换模型。
- **串行接力（默认）**：每次交接前确保当前修改可构建、可测试，并在任务单底部追加「交接记录（改了什么、跑了哪些验证、遗留风险）」。
- **额度红线**：若 Codex 触发额度或限流受限，必须立即中止并通知用户重置，不得擅自静默切换其他模型或绕行。
- **并行开发**：严禁两个 Agent 同时修改同一个工作目录，如需并行必须使用独立 worktree。

## 3. 工程硬约束（不可破坏）

1. **双数据库一致性**：凡涉及表结构、SQL 语法、新增 API 或新增 `server/*.mjs` 模块，必须同时保证 `server/db-sqlite.mjs` 与 `server/db-postgres.mjs` 行为一致，并同步更新 `Dockerfile` 的 `COPY` 清单与 `launcher/`。
2. **多场馆 SaaS 隔离与权限红线**：
   - 每个租户业务查询与写入必须严格校验 `gym_id` 边界，严禁跨馆读写。
   - 平台超管（`is_superadmin = 1`）负责开通/停用场馆与初始化首位馆长；馆长（`gym_admin`）可管理本馆教练与全馆学员归属；普通教练（`coach`）仅可读写名下学员（但共享本馆自定义动作库与训练模板）；小程序学员（`mp_student`）仅可读写 `student.user_id === session.userId` 且归属当前活跃场馆的本人数据。
   - 双通道会话统一走数据库有状态随机 Token（Web 端 `HttpOnly; SameSite=Lax` Cookie；小程序端 `Authorization: Bearer <token>`），禁止明文存密码或无鉴权兜底。
3. **训练业务不变量不可破坏**：
   - 草稿（`drafts`）与发布快照（`plans`）严格分离；已提交反馈的训练日禁止覆盖历史发布记录。
   - 写操作保持乐观锁（`rev`）或幂等标识。
   - 整周发布必须处于同一数据库事务内，遇冲突整周回滚。
   - 学员提交训练反馈时的单向备注（`feedback.note`）与疼痛说明（`pain_flags.note`）仅作日志留档，不提供双向回复或私信功能。
4. **代码可读性与禁止防御性垃圾**：
   - 严禁压缩单行代码风格；新增或重构代码必须多行排版、语义化命名、显式 TypeScript 类型。
   - 禁止空 `catch` 吞异常、废弃兼容层或死代码残留。
5. **测试与活库数据隔离**：
   - 所有验证脚本必须使用独立临时 `.tmp-verify-*` 数据目录与合成测试数据，严禁修改或污染 `data/studio.sqlite`。
   - 任何旧库迁移工具必须先完整备份源库，不得原地破坏现有数据。

## 4. 每次改动的验收门禁

1. **类型与构建**：执行 `npm.cmd run typecheck` 与 `npm.cmd run build`，确保零报错。
2. **后端与核心回归**：执行 `npm.cmd run verify:all`，确保隔离实例下的全部自动化套件通过（含多租户隔离、权限越权、训练不变量、统计/PR、旧库迁移与 PG/Dockerfile 静态校验）。
3. **交接记录**：在对应 `docs/tasks/TASK-*.md` 底部记录修改清单、验证输出与遗留风险。
