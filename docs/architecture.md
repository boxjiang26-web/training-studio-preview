# 系统架构现状与 V2 目标蓝图（Architecture）

最后更新：2026-12-25（V2.6 交付验收通过，15/15 全量自动化回归与微信 7 页 + 4 组件原生编译通过）

## 1. V2 总体架构

- **仓库形态**：单仓库 Monorepo：
  - `shared/`：跨端共享领域类型（`types.ts`）与纯计算模块（`strength-calc.ts`：总容量、Epley 1RM、`%1RM` 换算、PR 判定与周闭环计算）。
  - `server/`：原生 Node.js 24 HTTP API 服务，保留「统一核心路由层 + 极薄双库适配层（SQLite 本地开发 / PostgreSQL 云端生产）」。
  - `web-coach/`：React 19 + TypeScript（`esbuild` 打包至 `web-coach/dist/app.js`）独立教练/馆长/超管桌面端，采用 Apple 健康风浅/深双主题，支持通过 `API_BASE_URL` 配置解耦部署。
  - `miniprogram/`：微信原生小程序（WXML + WXSS + TypeScript + Canvas 2D），以教练与馆长端为主力工作台（`带课/排课`、`总览`、`模板库`、`管理` 与原生 Canvas 2D 所见即所得阶段小结长图导出），学员端收敛为「成果 / 我的」双 Tab（绑定学员直达成果页，`pages/today` 仅保留重定向壳）。
  - `tests/`：独立隔离实例自动化回归测试套件（`npm.cmd run verify:all`）。
- **部署目标**：标准 `Dockerfile` 容器部署至国内云服务器（配已备案 HTTPS 域名）或微信云托管（CloudRun），同时服务 Web 教练端与微信小程序；本地开发可通过 Node.js 24 + SQLite 直连 `127.0.0.1:4186` 联调。
- **动作库现状**：本阶段保持 `server/catalog.json`（648 条基础动作）与 `server/exercise-media.mjs` 既有逻辑不变，`custom_exercises` 升级为按 `gym_id` 场馆共享隔离。

## 2. 多场馆 SaaS 租户与权限模型

| 角色 | 登录通道 | 权限范围 |
| :--- | :--- | :--- |
| **平台超管（`is_superadmin=1`）** | Web Cookie | 开通/停用场馆、配置场馆基础信息、初始化场馆首位馆长账号 |
| **馆长（`gym_admin`）** | Web Cookie / 小程序教练 Token | 维护本馆名称/Logo/口号/默认周目标、创建/关联/禁用/重置本馆**教练**账号（禁止创建或管理同级馆长）、查看全馆学员并重新分配主责教练、全馆看板与排课管理 |
| **教练（`coach`）** | Web Cookie / 小程序教练 Token | 管理名下学员档案、生成/作废 7 天一次性 6 位绑定码、日草稿与发布、多周周期、模板批量发课、可视化体能推演与 PDF/长图报告、现场直记、手动测评、共享本馆模板与自定义动作 |
| **学员（`mp_student`）** | 小程序 Bearer Token | 微信 `wx.login()` 静默登录、输入 6 位码或扫码认领档案/加入场馆、跨馆切换、仅读写本人当前场馆训练/反馈/状态/成果数据 |

## 3. 核心数据表（SQLite & PostgreSQL 双库同步）

- **租户与身份**：`gyms`、`users`、`gym_staff`、`students`（含 `gym_id`, `coach_user_id`, `user_id`, `weekly_goal`, `profile`, `archived`）、`student_coaches`（同馆显式代课/协管教练授权）、`bind_codes`、`sessions`（含 `user_id`, `channel`, `active_gym_id`, `expires`）
- **核心训练与日志**包括 `drafts`、`plans`（区分 `kind: 'scheduled' | 'adhoc'`，临场直记不污染预设组数）、`workout_progress`、`feedback`、`readiness` 和 `assessments`（按 `metric + unit + condition` 严格区分测试条件）。反馈保留单向日志与疼痛说明，记录提交时间和来源。
- **场馆共享资产**：`training_teams`（按 `gym_id` + `coach_user_id`）、`training_templates`（按 `gym_id` 共享）、`custom_exercises`（按 `gym_id` 共享，`UNIQUE(gym_id, name)`）、`exercise_aliases`（本馆显式可逆别名表，仅读取归并、不改原始记录）
- **多周周期与统计报告**：`training_cycles`、`cycle_weeks`、`cycle_reviews`、`cycle_reports`、`stage_summaries`（教练人工确认后私发微信的阶段训练摘要）
- **已彻底移除**：`messages`、`ai_weeks`、`training_memory` 及全部 AI/DeepSeek 模拟沙盒模块

### 现场训练同步

- 日草稿与周期周草稿分别按版本自动保存，手动发布生成快照。动作的 `setTargets` 对应每组目标，`method` 与 `groupId` 决定轮换顺序。动作库收藏及最近使用以场馆、教练和当前浏览器为范围。
- 双端按当前会话和学员归属读取同一计划。执行进度使用 `plan` 与 `rev` 校验并发修改，仅同步勾选、实重、单位、次数或时长。相同内容重试幂等，冲突返回 409。档案和周目标共享 `profileRev`。
- 当已勾选或已修改默认实绩时，更新发布必须保留该动作的位置、标识和处方。换动作和迁移进度同事务完成。手动结课写入 `feedback` 并清除进度，来源由会话确定。未填写 RPE 的代记计入课次，但不参与 RPE 均值。历史仅有勾选的组不推算实际容量。

## 4. 表现可视化与事实阶段小结引擎（`server/analytics.mjs`、`server/synthesis.mjs`）

- **周闭环与 Weekly Streak**：按学员每周目标课次（默认 `3`，支持 `1–7`）统计外环（课次完成度）与内环（组数完成度），连续达标周数记为 Weekly Streak。
- **客观事实阶段小结（零黑盒、所见即所得）**：按自选区间（近 7/14/30 天或自定义日期）或关联训练周期自动对比上期，输出出勤锚点、同条件专项测评前后对照（秒数类保留 2 位小数）、最多 4 项去重主项动作真实前后对比（`liftHighlights`，无上期数据时自动对照本期首次实测）与可选 6 大肌群分布条；教练手记置顶且留空隐藏，Web 端与小程序端均提供所见即所得实时预览及同构高清长图 / PDF 导出。
- **个人 PR 自动判定**：负重动作按同动作历史最高 Epley 预估 1RM 与单组最大重量判定；自重/计时动作按同动作历史最高单组次数或最长秒数判定；提交反馈时即时返回 `newPrs[]`。
- **场馆断练流失预警**：活跃未归档学员连续 ≥7 天（可切 7/14/30 天）未完成训练自动预警。
