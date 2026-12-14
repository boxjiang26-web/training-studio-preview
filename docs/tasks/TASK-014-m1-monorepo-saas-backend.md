# 任务单：Milestone 1 — 瘦身 + Monorepo 重构 + 多场馆 SaaS 后端底座

- **任务编号**：`TASK-014`
- **对应阶段**：V2 Milestone 1（分 `14A`、`14B` 两步串行交付）
- **当前负责人（Agent）**：Codex（实现）→ Antigravity（验收）
- **状态**：已完成 ✅

---

## 1. 目标与范围

- **要解决的问题**：
  将单教练 AI 试验工作台重构为干净的 **多场馆 SaaS + 双端分离（Web 教练端 + 微信小程序学员端）** Monorepo 后端底座，彻底移除全部 AI 编排/DeepSeek 依赖与双向私信系统，同时保持 SQLite/PostgreSQL 双库一致性、`web-coach` 可正常编译构建、以及老数据库安全可迁移。

- **包含范围（In Scope）**：
  1. Monorepo 目录重构：`shared/`、`server/`、`web-coach/`、`miniprogram/`（占位说明）、`tests/`、`launcher/`。
  2. 彻底删除 AI 与双向私信相关文件、路由、表结构与旧测试脚本。
  3. `shared/types.ts` + `shared/strength-calc.ts`（含 `%1RM` 换算、PR 判定、周闭环辅助计算）。
  4. `server/db-sqlite.mjs` + `server/db-postgres.mjs` 多场馆 SaaS 全新双库 Schema 与幂等索引。
  5. `server/auth.mjs`：`scrypt` 加盐密码、平台超管引导初始化、Web Cookie + 小程序 Bearer 双通道有状态 Session、`wx.login` `code2Session` + 受控本地开发模拟登录、7 天一次性 6 位绑定码（支持认领教练预建档案与场馆公开入馆码）。
  6. `server/gyms.mjs`：超管建馆/停用/初始化馆长，馆长修改场馆品牌/周目标、管理本馆教练账号（建号/禁用/重置密码）、查看全馆学员并重新分配主责教练。
  7. `server/analytics.mjs`：学员 Apple 健康风表现聚合（`week`/`month`/`quarter`/`year` 四维趋势、周闭环双环、Weekly Streak、规则亮点文案、实时 PR 判定 `newPrs[]`）及教练/馆长场馆表现看板（闭环率、7/14/30 天断练预警、高 RPE/疼痛/低状态预警、近期 PR 喜报墙）。
  8. `server/server-core.mjs` 及所有域模块（`coach-tools.mjs`、`strength.mjs`、`readiness.mjs`、`profile-pain.mjs`、`assessments.mjs`、`cycles.mjs`、`cycle-review.mjs`、`cycle-reports.mjs`、`exercise-media.mjs`）全面接入多租户 `gym_id` 与角色权限校验，并提供完整 `/api/admin/*`、`/api/gym/*`、`/api/coach/*`、`/api/mp/*` 路由，彻底移除 `/api/trial`、`/api/messages/*`、`/api/coach/ai/*`、`/api/coach/copilot`、`/api/coach/memory/*`、`/api/coach/sim/*` 及周期内 AI 生成。
  9. `server/migrate-v1-to-v2.mjs`：先自动备份源 V1 SQLite 库，再将非模拟数据（`is_simulated = 0`）迁移到 V2 默认场馆与默认教练下，严禁覆盖破坏源库。
  10. `web-coach/` 最小化编译兼容适配（移除已删除的 AI/私信/沙盒组件引用、兼容新认证登录接口，确保 `npm.cmd run typecheck` 与 `npm.cmd run build` 全绿；完整 Apple 健康风 UI 重塑留待 Milestone 2）。
  11. 同步更新 `package.json`、`tsconfig.json`、`Dockerfile`、`launcher/launch.mjs`、`launcher/stop.mjs`、`.gitignore`、`.dockerignore`。
  12. `tests/` 全新隔离回归测试套件（`verify-all.mjs` 及 6 套专项验证）。

- **Explicit Non-Goals（严禁在本任务中擅自扩大范围）**：
  - 不做 Milestone 2 的教练端 Apple 健康风深浅双主题 UI 重塑、超管/馆长复杂前端页面或排课编辑器 UI 大改（仅保持 `web-coach/` 编译构建通过和基本登录可用）。
  - 不做 Milestone 3/4 的微信小程序页面与 Canvas 2D 开发（`miniprogram/` 仅建目录与 `README.md` 占位）。
  - 不改动动作库 `catalog.json` 内容与 `exercise-media.mjs` 视频/GIF 播放方案（保持原样）。
  - 不触碰或修改工作区现存的真实运行库 `data/studio.sqlite`（所有验证必须在 `.tmp-verify-*` 临时目录运行）。
  - 不留任何空 `catch` 吞错、单行压缩代码或旧 AI/私信兼容壳。

---

## 2. 锁定架构与接口契约

### 2.1 删除清单（必须彻底移除）

- 业务文件：`ai-config.mjs`、`ai-week.mjs`、`ai-week.tsx`、`coach-copilot.mjs`、`coach-copilot.tsx`、`training-memory.mjs`、`training-memory.tsx`、`exercise-retriever.mjs`、`simulator.mjs`、`simulate-athletes.mjs`、`sim-sandbox.tsx`、`messages.mjs`、`messages.tsx`
- 旧文档：`docs/deepseek-harness-guide.md`
- 旧测试文件（根目录全部旧 `verify*.mjs`、`test-browser.mjs`、`test-roster.mjs` 迁移或按需精简至 `tests/`；彻底移除 `verify-ai.mjs`、`verify-ai-retrieval.mjs`、`verify-copilot.mjs`、`verify-memory.mjs`、`verify-cycle-ai.mjs`、`verify-messages.mjs`、`verify-simulator.mjs`）

### 2.2 核心表结构（SQLite 与 PostgreSQL 语义严格一致）

1. **`gyms`**
   - `id`（SQLite `INTEGER PRIMARY KEY` / PG `SERIAL PRIMARY KEY`）
   - `slug TEXT NOT NULL UNIQUE`
   - `name TEXT NOT NULL`
   - `logo_url TEXT NOT NULL DEFAULT ''`
   - `slogan TEXT NOT NULL DEFAULT ''`
   - `default_weekly_goal INTEGER NOT NULL DEFAULT 3`
   - `status TEXT NOT NULL DEFAULT 'active'`（`active` | `suspended`）
   - `created_at TEXT NOT NULL`
2. **`users`**
   - `id`（PK 自增）
   - `username TEXT UNIQUE`（允许 NULL，教职登录账号）
   - `phone TEXT UNIQUE`（允许 NULL，教职手机号登录亦可）
   - `password_hash TEXT`（格式 `scrypt$<saltHex>$<derivedHex>`，允许 NULL）
   - `wechat_openid TEXT UNIQUE`（允许 NULL，小程序学员）
   - `wechat_unionid TEXT`（允许 NULL）
   - `display_name TEXT NOT NULL`
   - `avatar_url TEXT NOT NULL DEFAULT ''`
   - `is_superadmin INTEGER NOT NULL DEFAULT 0`
   - `disabled INTEGER NOT NULL DEFAULT 0`
   - `created_at TEXT NOT NULL`
3. **`gym_staff`**
   - `id`（PK 自增）
   - `gym_id INTEGER NOT NULL REFERENCES gyms(id)`
   - `user_id INTEGER NOT NULL REFERENCES users(id)`
   - `role TEXT NOT NULL`（`gym_admin` | `coach`）
   - `disabled INTEGER NOT NULL DEFAULT 0`
   - `created_at TEXT NOT NULL`
   - `UNIQUE(gym_id, user_id)`
4. **`students`**（场馆内学员档案；换教练只改 `coach_user_id`；跨馆时同一 `user_id` 对应不同 `gym_id` 记录）
   - `id`（PK 自增）
   - `gym_id INTEGER NOT NULL REFERENCES gyms(id)`
   - `coach_user_id INTEGER NOT NULL REFERENCES users(id)`
   - `user_id INTEGER REFERENCES users(id)`（NULL 表示待学员小程序扫码/输码认领）
   - `name TEXT NOT NULL`
   - `weekly_goal INTEGER NOT NULL DEFAULT 3`
   - `profile TEXT`（PG 用 `JSONB`）
   - `archived INTEGER NOT NULL DEFAULT 0`
   - `created_at TEXT NOT NULL`
   - 索引：`idx_students_gym_coach(gym_id, coach_user_id, archived)`、`idx_students_user(user_id)`
   - 部分唯一约束/逻辑保证：同一 `gym_id` 下同一个非空 `user_id` 仅可绑定 1 个未归档学员档案。
5. **`bind_codes`**
   - `code TEXT PRIMARY KEY`（6 位大写数字字母混合或 6 位数字防混淆码，服务端保证活跃唯一）
   - `gym_id INTEGER NOT NULL REFERENCES gyms(id)`
   - `student_id INTEGER REFERENCES students(id)`（非空=认领指定档案；NULL=场馆公开入馆码）
   - `coach_user_id INTEGER NOT NULL REFERENCES users(id)`
   - `created_by INTEGER NOT NULL REFERENCES users(id)`
   - `expires_at INTEGER NOT NULL`（PG 用 `BIGINT`，7 天有效）
   - `used_at INTEGER`（PG 用 `BIGINT`，NULL 表示未使用；档案认领码一次性消费）
   - `used_by_user_id INTEGER REFERENCES users(id)`
6. **`sessions`**
   - `token TEXT PRIMARY KEY`（SHA-256 hex）
   - `user_id INTEGER NOT NULL REFERENCES users(id)`
   - `channel TEXT NOT NULL`（`web_coach` | `mp_student`）
   - `active_gym_id INTEGER REFERENCES gyms(id)`
   - `expires INTEGER NOT NULL`（PG 用 `BIGINT`）
   - `created_at TEXT NOT NULL`
7. **租户隔离业务表**
   - `drafts(owner, day, rev, items, PRIMARY KEY(owner, day))`（`owner` 为 `students.id`）
   - `plans(id, owner, day, rev, items, UNIQUE(owner, day, rev))`
   - `feedback(id, plan UNIQUE, rpe, note, sets, set_logs, pain_flags, submitted_at)`
   - `readiness(student, day, sleep, fatigue, soreness, mood, note, score, updated, PRIMARY KEY(student, day))`
   - `assessments(student, day, metric, unit, score, PRIMARY KEY(student, metric, unit, day))`
   - `training_teams(id, gym_id, coach_user_id, name, members)`
   - `training_templates(id, gym_id, created_by, name, items, shared INTEGER NOT NULL DEFAULT 1)`
   - `custom_exercises(id, gym_id, created_by, name, category, muscles, equipment, notes, created, UNIQUE(gym_id, name))`
   - `training_cycles(id, student, goal, start_day, weeks)`、`cycle_weeks`、`cycle_reviews`、`cycle_reports`

### 2.3 API 契约清单

#### A. 教练 Web 端认证（Cookie `studio_session`，同时也允许 Header `x-studio-session` 便于自动化测试）
- `GET /api/auth/coach/me` → `{ authenticated, user, memberships, activeGym, isSuperadmin }`（未登录返回 `{ authenticated: false }`）
- `POST /api/auth/coach/login` `{ identifier, password }`（`identifier` 支持匹配 `username` 或 `phone`）→ 设置 `HttpOnly; SameSite=Lax` Cookie，返回 `{ ok: true, user, memberships, activeGym }`；错误返回 `401`
- `POST /api/auth/coach/switch-gym` `{ gymId }` → 更新当前会话 `active_gym_id`（校验属于本人有效 `gym_staff` 记录），返回 `{ ok: true, activeGym }`
- `POST /api/auth/coach/change-password` `{ currentPassword, newPassword }` → 更新密码并吊销本人其他旧 Web 会话
- `POST /api/auth/coach/logout` → 删除当前 Session 并清除 Cookie
- **超管自动引导**：服务启动时若配置了 `SUPERADMIN_USER` 与 `SUPERADMIN_PASSWORD`（未配置则不硬编码默认密码，仅测试或显式环境启用），幂等确保超管账号存在。

#### B. 平台超管接口（仅 `is_superadmin = 1` 返回 200，其余 `403`）
- `GET /api/admin/gyms` → 全部场馆列表（含教练数、活跃学员数、状态）
- `POST /api/admin/gyms` `{ name, slug, slogan?, logoUrl?, defaultWeeklyGoal?, adminUsername, adminPhone?, adminPassword, adminDisplayName }` → 单事务创建场馆 + 首位 `gym_admin` 用户与 `gym_staff` 关系，返回 `{ gym, admin }`
- `POST /api/admin/gyms/status` `{ gymId, status: 'active' | 'suspended' }` → 启用/停用场馆（停用后该馆所有非超管请求拦截返回 `403`）

#### C. 馆长管理接口（`gym_admin` 或 `is_superadmin` 在指定场馆上下文可用，普通 `coach` 返回 `403`）
- `GET /api/gym/settings` / `POST /api/gym/settings` `{ name, logoUrl, slogan, defaultWeeklyGoal }`
- `GET /api/gym/staff` → 本馆全部教练与馆长列表
- `POST /api/gym/staff/create` `{ username, phone?, password, displayName, role: 'coach' | 'gym_admin' }` → 在本馆创建教职账号
- `POST /api/gym/staff/status` `{ userId, disabled: boolean }` → 禁用/启用本馆教练并立即清理其会话
- `POST /api/gym/staff/reset-password` `{ userId, newPassword }` → 重置本馆教练密码并踢下线
- `POST /api/gym/students/reassign` `{ studentId, coachUserId }` → 将本馆学员重新分配给本馆另一位活跃教练（历史记录完整保留）

#### D. 教练工作台核心接口（`web_coach` 渠道，严格限定 `active_gym_id`）
- `GET /api/me` → 返回当前登录教练/馆长身份、活跃场馆信息、本馆可用动作与自定义动作、可见学员列表（`coach` 仅看自己名下，`gym_admin` 可看全馆并可按 `coachUserId` 筛选，含已归档列表、绑定状态 `bound: boolean`、周目标 `weeklyGoal`）
- `POST /api/students` `{ name, weeklyGoal?, coachUserId? }` → 在当前场馆建档（普通教练强制挂自己名下；馆长可指定本馆教练）
- `POST /api/coach/student/update` `{ student, name?, weeklyGoal? }`
- `POST /api/coach/student/archive` `{ student, archived }`
- `POST /api/coach/student/bind-code` `{ student }` → 作废该学员未使用的旧码并生成 7 天有效一次性 6 位绑定码，返回 `{ code, student, gymId, expiresAt, mpScene }`
- `POST /api/coach/student/unbind` `{ student }` → 解绑学员小程序账号关联并清理其对应会话
- `POST /api/coach/gym-join-code` `{ coachUserId? }` → 生成本馆公开入馆码（`student_id = NULL`，7 天有效，新学员扫码可自助建档并归属指定教练）
- `GET /api/calendar`、`GET /api/day`、`POST /api/draft`、`POST /api/draft/delete`（清空未发布草稿）、`POST /api/draft/copy`（从历史日期复制课表到目标日期草稿）、`POST /api/draft/import-template`（从本馆模板导入单日草稿）、`POST /api/publish`
- `GET /api/coach/overview?day=YYYY-MM-DD&churnDays=7` → Apple 健康风场馆/教练表现看板（活跃学员数、本周闭环率、今日待练/已完成、高 RPE 预警、近 7 日疼痛预警、今日低状态预警、连续 ≥`churnDays` 天断练流失预警 `churnAlerts`、近期破 PR 喜报 `recentPrs`、今日明细）
- `GET /api/coach/student/analytics?student=<id>&range=week|month|quarter|year&day=YYYY-MM-DD` → 复用 `analytics.mjs` 返回单学员 Apple 健康表现数据（含各动作最新 1RM 映射 `latestE1rms` 供 `%1RM` 自动换算使用）
- 保留并多租户隔离：`GET/POST /api/coach/exercises`、`GET/POST /api/coach/teams/*`、`GET/POST /api/coach/templates/*`、`GET/POST /api/coach/assessments/*`、`GET/POST /api/coach/profile`、`GET/POST /api/coach/personal-report`、`GET /api/readiness`、`GET/POST /api/coach/cycle/*`（已移除 `generate` AI 路由）

#### E. 微信小程序学员端接口（`Authorization: Bearer <token>`，渠道 `mp_student`）
- `POST /api/mp/auth/wechat-login` `{ code, displayName?, avatarUrl? }`
  - 配置了 `WECHAT_APPID` & `WECHAT_SECRET` 时调用微信 `jscode2session` 换 `openid`；
  - 若环境变量 `ALLOW_DEV_MP_LOGIN=1`（或测试模式显式启用）且 `code` 以 `dev:` 开头（如 `dev:athlete-a`），在本地直接映射为稳定测试 `openid`，绝不在未开启开关时放行！
  - 返回 `{ token, user, memberships, activeMembership }`（`memberships` 为该微信已绑定的所有未归档且场馆活跃的学员档案列表）。
- `POST /api/mp/auth/bind` `{ code, displayName? }` → 使用 6 位绑定码：
  - 若 `bind_codes.student_id` 非空：校验未过期未使用、目标档案尚未绑定他人，将 `students.user_id = currentUser.id`，标记 `bind_codes.used_at`，切换会话 `active_gym_id` 并返回最新 `memberships` 与 `activeMembership`；
  - 若 `bind_codes.student_id` 为空（公开入馆码）：若该用户在目标馆已有未归档档案则直接复用，否则新建 `students` 档案并挂在 `bind_codes.coach_user_id` 名下。
- `POST /api/mp/auth/switch-gym` `{ gymId }` → 校验当前微信用户在该馆拥有有效学员档案，更新 `sessions.active_gym_id` 并返回新 `activeMembership`。
- `POST /api/mp/auth/logout` → 销毁当前小程序 Bearer Session。
- `GET /api/mp/me` → 当前用户、已加入场馆列表、当前场馆品牌（`name`/`logoUrl`/`slogan`）与主责教练名、个人档案、周目标、本馆自定义动作列表。
- `POST /api/mp/profile` `{ weeklyGoal?, profile? }` → 学员更新自己的周目标（1–7）或基础体征信息。
- `GET /api/mp/calendar?day=YYYY-MM-DD`、`GET /api/mp/day?day=YYYY-MM-DD`
- `GET /api/mp/readiness?day=YYYY-MM-DD`、`POST /api/mp/readiness`
- `POST /api/mp/feedback` `{ day, plan, rpe, note, sets?, setLogs?, painFlags? }` → 保持原有幂等与不可覆盖不变量，提交后即时调用 `analytics.mjs` 返回 `{ id, painAlert, metrics, newPrs, weeklyRing, streakWeeks, gymBrand }`（供小程序课后庆祝页与战报长图直接使用）。
- `GET /api/mp/analytics?range=week|month|quarter|year&day=YYYY-MM-DD` → 返回 Apple 健康 4 大卡片数据（`weeklyRing`、`streakWeeks`、`volumeSeries`、`rpeSeries`、`e1rmSeries`、`personalRecords`、`readinessSeries`、`painHistory`、`assessments`、`highlights` 纯规则亮点文案）。
- `GET /api/mp/cycle-weeks`、`GET /api/mp/cycle-reports`、`GET /api/mp/exercises`（返回当前场馆共享自定义动作 + 目录元数据，供小程序查阅）。

### 2.4 统计引擎口径（`server/analytics.mjs`）

- **周起始日**：周一至周日（ISO 习惯，与现有日历一致）。
- **周闭环**：`completedSessions / weeklyGoal`（外环）与 `completedSets / plannedSets`（内环）。
- **Weekly Streak**：从当前周或上一完整周往前连续计数「`completedSessions >= weeklyGoal`」的周数（本周尚未结束但已达标计入；本周未达标但上周达标时从上周起算不提前清零）。
- **PR 自动判定**：
  - 负重动作（`unit === '次'` 且存在 `done && weight > 0 && reps > 0`）：分别检测 **Epley 预估 1RM（kg）** 与 **单组最大实际重量（kg）**；严格大于该学员此动作所有历史较早场次的最大值时记入 `newPrs`。
  - 自重/计时动作（无有效负重但有 `done` 组）：`unit === '次'` 按单组最大完成次数、`unit === '秒'` 按单组最长秒数（来自 `reps` 或计划 `qty`）与历史严格比较。
- **断练预警**：活跃未归档学员中，最近一次已完成训练日（`plans` join `feedback`）早于 `day - churnDays`（或从未完成且有已发布计划/建档满 `churnDays` 天）即列入 `churnAlerts`。

### 2.5 旧库迁移脚本（`server/migrate-v1-to-v2.mjs`）

- CLI 用法：`node server/migrate-v1-to-v2.mjs --source <v1.sqlite> --target <v2.sqlite> [--gym-name <name>] [--admin-user <user>] [--admin-pass <pass>]`
- 强制安全约束：
  1. 若 `--source` 与 `--target` 相同，必须先复制完整备份到 `<sourceDir>/backups/studio-v1-<timestamp>.sqlite`（同时处理 WAL checkpoint 或拷贝完整只读快照），绝不裸写覆毁；
  2. 只迁移 `is_simulated = 0`（或无该列时全量）的学员及其 `drafts`、`plans`、`feedback`、`readiness`、`assessments`、`training_cycles`、`cycle_weeks`、`cycle_reviews`、`cycle_reports`、`training_teams`、`training_templates`、`custom_exercises`；
  3. 跳过 `messages`、`ai_weeks`、`training_memory` 与模拟学员数据；
  4. 所有迁移学员归入默认初始化场馆与默认馆长/教练名下，支持幂等校验并输出详细 JSON 迁移报告。

---

## 3. 分步执行计划

- **Step 14A（Monorepo + 瘦身 + Shared + 双库 Schema + Auth + Gyms）**：
  - 完成目录搬迁与死代码/AI/私信清理；
  - 落地 `shared/types.ts`、`shared/strength-calc.ts`、`miniprogram/README.md`；
  - 落地 `server/db-sqlite.mjs`、`server/db-postgres.mjs`、`server/auth.mjs`、`server/gyms.mjs`。
- **Step 14B（Analytics + 域模块多租户接线 + Migration + 最小 Web 编译适配 + 基础设施 + 全量回归）**：
  - 落地 `server/analytics.mjs`、`server/server-core.mjs`、`server/coach-tools.mjs`、`server/strength.mjs`、`server/readiness.mjs`、`server/profile-pain.mjs`、`server/assessments.mjs`、`server/cycles.mjs`、`server/cycle-review.mjs`、`server/cycle-reports.mjs`、`server/server.mjs`、`server/server-postgres.mjs`、`server/migrate-v1-to-v2.mjs`；
  - 更新 `web-coach/` 去掉已删 AI/私信/沙盒引用并接通新 `/api/auth/coach/login`；
  - 更新 `package.json`、`tsconfig.json`、`Dockerfile`、`launcher/launch.mjs`、`launcher/stop.mjs`、`.gitignore`、`.dockerignore`；
  - 在 `tests/` 落地并跑通全套 6 个核心回归脚本与 `verify-all.mjs`。

---

## 4. 验收标准（Definition of Done）

- [x] 根目录及子目录彻底无 AI / DeepSeek / `messages` 残留代码与旧测试脚本
- [x] `npm.cmd run typecheck` 通过（零报错）
- [x] `npm.cmd run build` 通过（成功生成 `web-coach/dist/app.js`）
- [x] `server/db-sqlite.mjs` 与 `server/db-postgres.mjs` 表结构、占位符与约束一致，`Dockerfile` 静态校验通过（包含所有 `server/*.mjs` 传递依赖）
- [x] `npm.cmd run verify:all` 在隔离临时目录全部通过：
  1. `tests/verify-m1-saas-auth.mjs`：超管建馆、馆长建教练、禁用/改密踢下线、Web Cookie + 小程序 Bearer、6 位绑定码一次性认领、公开入馆码与跨馆切换
  2. `tests/verify-m1-tenant-isolation.mjs`：双场馆 A/B 严格隔离（教练/馆长/学员均无法跨馆读写、馆内教练 A 不可读写教练 B 学员、馆长可重新分配学员且历史数据完整保留、停用场馆全员拦截 403）
  3. `tests/verify-m1-training-invariants.mjs`：草稿/发布快照分离、已反馈训练日不可覆盖、乐观锁 `rev` 冲突 409、复制历史日/导入模板/清空草稿、单向备注保留且无私信接口（404）、整周原子发布遇冲突全回滚、自定义动作与模板本馆共享且跨馆隔离、测评 CSV 导入与 CRUD
  4. `tests/verify-m1-analytics-pr.mjs`：周闭环双环、Weekly Streak（含本周进行中不提前清零）、负重 Epley 1RM/最大重量与自重/计时 PR 自动触发 `newPrs[]`、教练看板断练流失预警（7/14/30d）与高 RPE/疼痛/低状态预警
  5. `tests/verify-m1-migration.mjs`：构造合成 V1 SQLite 库（含真实学员 + 模拟学员 + messages/ai_weeks/training_memory），验证备份生成、仅迁非模拟数据、跳过垃圾表、迁移后所有 V2 接口可正常读写
  6. `tests/verify-m1-pg-dockerfile.mjs`：验证 `db-postgres.mjs` 占位符转换、双库 DDL 关键字兼容、`Dockerfile` 覆盖全部运行时模块与静态资源、旧 AI/私信路由全部 404
- [x] 现存活库 `data/studio.sqlite` 未被任何测试或脚本修改

---

## 5. 交接记录（由执行 / 验收 Agent 追加）

*待 Milestone 1 完成后追加。*

### 2026-12-14 · Codex · Step 14A 交接

- 迁移后端 17 个文件、Web 16 个文件与 2 个共享模块，新增小程序说明与 tests 占位。移除指定的 13 个业务文件、旧指南、25 个根目录测试、旧打包产物和相关引用。动作目录、媒体模块与原文件 Git 哈希一致。同步修正构建、启动、Docker 和共享导入路径，清理试验登录并更新教练登录表单调用。
- server/schema.mjs 统一 18 张表和索引。适配器及事务回调提供 one、all、run、insertReturningId、upsertDraft、insertPlanIfAbsent。SQLite 外部操作与事务串行，事务内只使用回调 tx。双入口已调用 ensureBootstrapSuperadmin。会话有效期取 30 天，库内仅存 SHA-256 摘要。禁用教职清理本馆 Web 会话，跨馆共用账号的全局改密由本人或平台超管执行。
- 14B 请在 server-core.mjs 分发 handleAuthRoute(db, route, body, isPost, req, res) 和 handleGymRoute(db, route, body, isPost, req)，二者自行管理事务。业务路由使用 resolveSession(tx, req)，未登录返回 null，失效成员资格或停馆抛 403。绑定辅助函数在写事务中调用，参数依次为 tx、session、studentId（公开码为可选 coachUserId）。旧 owner 路由暂拒绝访问，切勿把新会话直接映射为旧 owner=0。需继续完成域隔离、归档时处理绑定码与会话、统计、迁移、Web 编译适配和测试。
- 验证通过：五个目标模块及 server-core 导入、全部服务模块语法、shared 严格类型检查、npm.cmd run build、临时 SQLite 模块级冒烟。覆盖超管引导、重复账号建馆回滚、角色与双通道、改密/禁用、过期与重复码、并发认领、同馆重复档案冲突、公开入馆、跨馆切换/越权、重新分配、解绑和停馆。微信使用开发登录和模拟响应，PG 仅静态检查，未联调外部服务。已删除 .tmp-verify-14a，未访问真实 SQLite 数据库。
- 未通过：npm.cmd run typecheck 仍有旧 Web 学员视图及 API 响应类型错误，npm.cmd run verify:all 缺少 14B 的 tests/verify-all.mjs。当前阶段不能作为完整 HTTP 应用验收。

### 2026-12-14 · Codex · Step 14B 交接

- 已完成实现和本地回归，交由 Antigravity 集成验收。沿用 14A 的双库 Schema 和双通道登录。修正 `server/gyms.mjs` 用户名与手机号的同字段、跨字段冲突校验。新增 `server/scope.mjs`，在 `server/server-core.mjs` 和所有训练域模块统一限定活跃馆、主责教练或本人档案。归档同步清理未使用认领码及对应馆的小程序会话。团队分发、周报及测评 CSV 按当前归属校验。
- 新增 `server/analytics.mjs`，复用共享力量和 ISO 周计算。趋势按自然周、月、季、年起点至参考日统计，周计划组数取全周最新发布快照。看板周闭环率取已达标人数占可见活跃学员的百分比。首次有效成绩作为个人纪录，previous 和 delta 为 null。保留单向日志、反馈幂等、草稿版本检查和整周冲突回滚。PG 写事务使用串行化隔离，并将并发冲突映射到 409。
- 新增 `server/migrate-v1-to-v2.mjs` 和 `npm.cmd run migrate -- --source <旧库> --target <目标库>`。SQLite 在线备份 API 先保存含 WAL 数据的快照，再在内存中构建并校验 13 张业务表的行数、完整性和外键。原路径迁移前应停服，避免备份期间继续写入。异路径已有内容不一致时拒绝覆盖。未传 `--admin-pass` 且未配置 `MIGRATION_ADMIN_PASSWORD` 时不设置默认密码，需超管重置馆长密码。大库迁移前应确认可用内存。
- 更新 `shared/types.ts`、`web-coach/`、构建和启动脚本、Dockerfile 及忽略清单。移除 Web 学员视图和计时器，仅保留教练登录、编排及反馈查看。启用 noImplicitAny。未做 M2 页面重塑或小程序页面开发。动作目录及媒体实现未改。
- 最终验证均退出 0。运行 `npm.cmd run typecheck` 无报错，`npm.cmd run build` 生成 `web-coach/dist/app.js`（约 1.3 MB），`npm.cmd run verify:all` 输出 PASS saas-auth、tenant-isolation、training-invariants、analytics-pr、migration、pg-dockerfile。补充覆盖并发认领、并发保存、跨年 ISO 周、补录及磅换算、不同 PR 独立触发、原路径 WAL 备份、无模拟列的旧库、重复迁移及迁移后 HTTP 读写。server、launcher、tests 全部 mjs 通过 node --check。隔离实例已退出，工作区无 `.tmp-verify-*` 残留，未访问真实运行库。
- 验收边界：SQLite 与本地开发微信身份已实测。PostgreSQL 和 Docker 仅完成静态检查，未连接真实 PG、构建容器镜像或联调微信服务。Web 验证限于类型、构建、静态资源和 HTTP 接口，未做浏览器交互验收。

### 2026-12-14 · Antigravity · Milestone 1 集成验收与复审

- 独立审阅了 `server/schema.mjs`、`server/auth.mjs`、`server/gyms.mjs`、`server/scope.mjs`、`server/server-core.mjs`、`server/analytics.mjs`、`server/migrate-v1-to-v2.mjs`、`server/db-postgres.mjs`、`Dockerfile` 与 `launcher/launch.mjs`。
- 审阅微调：修正 `server/analytics.mjs` 断练预警临界日判定由 `lastDay < cutoff` 改为 `lastDay <= cutoff`（确保恰好满 7 天未完成训练即触发 `≥7 天` 预警，与建档日期判定一致），并在 `tests/verify-m1-analytics-pr.mjs` 补齐 6 天/7 天边界断言。
- 独立复跑最终门禁：`npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all`（6/6 全通过），全仓扫描确认零 AI/DeepSeek/`messages`/`/api/trial` 残留，现存活库 `data/studio.sqlite` 未受影响，无 `.tmp-verify-*` 临时目录残留。
- 结论：**Milestone 1 验收通过**，具备启动 Milestone 2（教练端 Apple 健康双主题 UI + 场馆看板 + 排课提效）的条件。
