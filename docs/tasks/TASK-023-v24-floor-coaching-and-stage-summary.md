# TASK-023 · Bodywork V2.4 半私教现场直记、带条件测评、可逆别名与阶段训练摘要

## 背景与目标（基于 `01-开发方向.md` 对齐冻结）

- **目标场景**：半私教馆（同时带 1–3 名学员，临场按专项、能力与当天状态灵活调整）及专业训练机构，让教练少做重复操作、让训练成果更容易客观向学员/家长解释。
- **核心原则**：
  1. 保留现有专业预设处方计划（`scheduled`）与学员自主训练闭环，在同一产品中补齐轻量现场路径；
  2. 严格区分草稿、计划目标与实际表现；没有预发计划也能完成临场记录、回看和复用，教练提交立即生效无需学员二次确认；
  3. 同一动作/测试优先复用历史名称，跨叫法仅支持**教练显式确认的可逆别名**，不同单位或不同测试条件**绝不自动合并**，单次观测仅呈单次结果、缺失不补零；
  4. 阶段交付先做**人工确认后私发微信的客观文字摘要**，不自动外发；未成年学员默认不公开、不自动分享，生成前显式确认接收对象；
  5. 全端 UI 文案去营销化，将「战报」统一改为「训练总结 / 训练记录卡」。
- **本轮不做**：约课排班、重型半月/月度营销长图、独立简易版 App、公开广场分享、AI/私信；严禁修改暂缓的 `TASK-021` 视频未提交文件或活库 `data/studio.sqlite`。

---

## Stage 1 · 核心后端、双库迁移与回归套件（由 Codex 负责）

### 1. 双库 Schema 升级与幂等安全迁移（SQLite & PostgreSQL 同步，21 → 23 表，API 升至 `2.4`）
- **`plans` 表增加 `kind`**：
  - `kind TEXT NOT NULL DEFAULT 'scheduled' CHECK(kind IN ('scheduled','adhoc'))`
  - 已有数据库启动时幂等检测并 `ALTER TABLE plans ADD COLUMN kind TEXT NOT NULL DEFAULT 'scheduled'`（SQLite 与 PostgreSQL 同步兼容）。
- **`assessments` 表增加 `condition` 与 `note`，并将主键扩展为 `(student, metric, unit, condition, day)`**：
  - `condition TEXT NOT NULL DEFAULT ''`、`note TEXT NOT NULL DEFAULT ''`
  - **SQLite 升级**（`server/db-sqlite.mjs`）：检测 `PRAGMA table_info(assessments)` 若缺少 `condition` 列，先 `VACUUM INTO` 备份，再在 `BEGIN IMMEDIATE` 事务中建新表迁移旧行（`condition=''`, `note=''`）、验证 `PRAGMA foreign_key_check` 并替换表与重建 `assessments_student_day` 索引。
  - **PostgreSQL 升级**（`server/db-postgres.mjs` `postgresInitialization()`）：`ADD COLUMN IF NOT EXISTS condition TEXT NOT NULL DEFAULT ''`、`ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT ''`，并通过 `DO $$` 检查主键是否包含 `condition`，若不含则安全 `DROP CONSTRAINT` + `ADD PRIMARY KEY (student, metric, unit, condition, day)`。
- **新增第 22 张表 `exercise_aliases`**：
  ```sql
  CREATE TABLE IF NOT EXISTS exercise_aliases(
    gym_id INTEGER NOT NULL REFERENCES gyms(id),
    scope TEXT NOT NULL CHECK(scope IN ('exercise','assessment')),
    alias_name TEXT NOT NULL,
    canonical_name TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY(gym_id, scope, alias_name)
  );
  CREATE INDEX IF NOT EXISTS idx_exercise_aliases_canonical ON exercise_aliases(gym_id, scope, canonical_name);
  ```
- **新增第 23 张表 `stage_summaries`**：
  ```sql
  CREATE TABLE IF NOT EXISTS stage_summaries(
    id TEXT PRIMARY KEY NOT NULL,
    gym_id INTEGER NOT NULL REFERENCES gyms(id),
    student_id INTEGER NOT NULL REFERENCES students(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    start_day TEXT NOT NULL,
    end_day TEXT NOT NULL,
    recipient TEXT NOT NULL CHECK(recipient IN ('student','guardian')),
    items_json TEXT NOT NULL,
    explanation TEXT NOT NULL,
    next_step TEXT NOT NULL,
    summary_text TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_stage_summaries_student ON stage_summaries(student_id, created_at);
  ```
- **`StudentProfile` 扩展**（`server/profile-pain.mjs` + `shared/types.ts` + `miniprogram/utils/types.ts`）：
  - 新增可选 `isMinor?: boolean` 与 `reportRecipient?: '' | 'student' | 'guardian'`；未成年学员未指定接收对象时默认视为 `'guardian'`。
- 同步更新 `server/server-core.mjs`（`/healthz` 返回 `X-Bodywork-API: 2.4`）、`launcher/launch.mjs`、`server/migrate-v1-to-v2.mjs` 与 `tests/verify-m1-pg-dockerfile.mjs`（23 表校验与新增表白名单）。

### 2. 无预发计划临场直记与有计划临场加记（严格隔离目标与实际）
- **新增 `POST /api/coach/adhoc/save` 与 `POST /api/mp/coach/adhoc/save`**：
  - 入参：`{ student, day, entries: Array<{ name: string; unit?: '次' | '秒'; loadUnit?: 'kg' | 'lb' | '自重'; load?: number | null; reps?: number | null; note?: string; setLogs?: SetLogEntry[] }>, rpe?: number | null, note?: string, confirm?: boolean }`
  - 规则：
    - 校验学员访问权限（含同馆代课教练）与日期格式；若当天已有 `feedback`，返回 `409`（已确认记录不可覆盖）；若当天已有未提交的 `scheduled` 计划，返回 `409`（提示使用有计划加记或原计划记录，不混用目标与实际）。
    - `entries` 支持 1–30 条；若 `name` 不在系统库且不在本馆 `custom_exercises`（1–60 字），自动在本馆创建 `custom_exercises(category='custom')` 以便后续复用。
    - 不强制逐组填写：若未传 `setLogs`，将 `{ load, loadUnit, reps, unit, note }` 自动规整为 1 组 `done: true` 的 `adHoc: true` 关键表现项（`cue` 存单条备注）；若传入 `setLogs` 则按组规整。
    - 写入/更新当天 `plans(kind='adhoc')`（**绝不写入 `drafts`**）：`confirm: false` 写入 `workout_progress(source='coach')` 便于半私教切人续记；`confirm: true` 直接写入 `feedback(source='coach')` 并清除 `workout_progress`，**无需学员二次确认即生效**，返回 `{ plan, feedback, newPrs, weeklyRing, streakWeeks }`。
- **新增 `POST /api/coach/floor/append` 与 `POST /api/mp/coach/floor/append`**：
  - 在当天已有未提交计划（`scheduled` 或 `adhoc`）时，允许教练在计划末尾追加一个临场实际动作（标记 `adHoc: true`，不修改前面已有动作的位置、处方目标与已记录组次），新生成 `plan.rev` 并保留全部已有 `workout_progress`（若传 `load`/`reps` 则同时将新动作首组记为完成）。
- **统计与回看适配**：
  - `computeStudentAnalytics`、`computeCoachOverview`、`sessionSummary`、`cycle-review`、`personal-report` 读取 `p.kind`：
    - `kind === 'adhoc'` 的计划与 `adHoc: true` 的临场追加动作不计入预设 `plannedSets` 分母（避免把实际记录伪装成计划目标）；
    - 已提交 `feedback` 的 `adhoc` 记录正常计入周完成课次、`volumeSeries`、`e1rmSeries`、`personalRecords`、`muscleComparison` 与 `previousPerformances`。
  - `GET /api/day`、`GET /api/mp/day`、`GET /api/mp/coach/day` 返回 `plan.kind`，且 `/api/mp/coach/day` 与 `/api/mp/coach/me?day=` 额外返回该学员的：
    - `recentHighlights`（最近一次已完成训练日日期 + 前 3 条动作实绩摘要 + 最近 3 条测评含 `condition`）；
    - `recentExerciseNames`（该学员历史记录过的动作名，按最近使用倒序）与 `recentAssessmentMetrics`（历史测评 `{ metric, unit, condition, lastScore, lastDay }`，便于录入时优先复用）。
  - `GET /api/mp/me` 与 `GET /api/mp/session-summary` 透出 `isMinor: Boolean(profile?.isMinor)`。

### 3. 带测试条件的专项测评与手机端开放（`server/assessments.mjs`）
- 升级 `GET /api/coach/assessments/history`、`POST /api/coach/assessments/{create,update,delete}`，并向手机教练端同步开放 `/api/mp/coach/assessments/{history,create,update,delete}`：
  - 新增 `condition`（0–40 字，trim，默认 `''`）与 `note`（0–120 字，trim，默认 `''`）；
  - 唯一键 `(student, metric, unit, condition, day)`，查询与前端分组均严格区分 `condition`，不同条件绝不合并；
  - `personal-report` 与 `computeStudentAnalytics` 返回的 `assessments` / `scores` 同步带出 `condition` 与 `note`。

### 4. 本馆级显式可逆别名模块（`server/aliases.mjs`）
- 路由（Web + 小程序教练端双通）：
  - `GET /api/coach/aliases` & `GET /api/mp/coach/aliases`
  - `GET /api/coach/aliases/preview?scope=&aliasName=&canonicalName=&student=`（及 `/api/mp/coach/aliases/preview`）：返回两边在当前学员与本馆的最近实绩、单位列表及是否可安全绑定（`compatible`, `reason`）。
  - `POST /api/coach/aliases/set` & `POST /api/mp/coach/aliases/set`：`{ scope: 'exercise' | 'assessment', aliasName, canonicalName, student? }`
    - 硬校验：禁止自指；禁止链式传递（`canonicalName` 本身不能是已有别名、`aliasName` 不能已被其他别名指向）；若检测本馆/学员历史记录存在单位冲突（如 `次` vs `秒` 或 `cm` vs `m`），返回 `409` 拒绝绑定。
    - 绝不篡改历史 `plans` / `assessments` 原始记录。
  - `POST /api/coach/aliases/delete` & `POST /api/mp/coach/aliases/delete`：`{ scope, aliasName }`，删除后立即还原。
- **读取侧归并**：
  - `trainingHistoryFor`（上次实绩）、`computeStudentAnalytics`（PR / e1RM / 肌群对比）和阶段摘要候选聚合按本馆 `exercise_aliases` 映射 `alias_name -> canonical_name`（仅在同单位且测评同条件下合并），保留 `rawName` 透明可追溯。

### 5. 阶段训练摘要模块（`server/stage-summary.mjs`）
- 路由（Web + 小程序教练端双通）：
  - `GET /api/coach/stage-summary/candidates?student=&start=&end=`（及 `/api/mp/coach/stage-summary/candidates`）：
    - 汇总区间内正式提交的训练动作实绩（按 `canonicalName + unit` 分组）和测评成绩（按 `canonicalName + unit + condition` 严格分组）。
    - 每组返回 `key`, `kind`, `name`, `unit`, `condition`, `points`（每点含 `day, value, display, rawName, note`）, `count`, `comparable`（`count >= 2`）, `comparisonText`（单次显示 `YYYY-MM-DD：45 cm（仅 1 次记录）`，两次及以上显示 `YYYY-MM-DD 42 cm → YYYY-MM-DD 45 cm（+3 cm，共 N 次同条件记录）`，绝不补零、绝不推断因果）。
    - 返回 `{ student, isMinor, defaultRecipient, candidates, summaries }`。
  - `POST /api/coach/stage-summary/create` & `POST /api/mp/coach/stage-summary/create`：
    - `{ student, startDay, endDay, recipient: 'student' | 'guardian', selectedKeys: string[], explanation: string, nextStep: string }`
    - 校验至少选择 1 条记录或填写说明，服务端按所选可比记录 + 教练解释 + 下阶段建议生成克制客观的 `summaryText`（不自动外发、不含公开分享链接），持久化写入 `stage_summaries` 并返回完整记录。
  - `GET /api/coach/stage-summary/list?student=`（及 `/api/mp/coach/stage-summary/list`）与 `POST /api/coach/stage-summary/delete`。

### 6. 双端共享类型与专项回归
- 同步更新 `shared/types.ts` 与 `miniprogram/utils/types.ts`（确保字节一致）。
- 新增 `tests/verify-v24-floor.mjs` 并接入 `tests/verify-all.mjs`，覆盖：
  1. 无预发计划临场暂存/确认生效（无需学员二次确认）、`plannedSets` 不污染、进入上次实绩/PR/趋势；
  2. 有计划临场追加不破坏已开始动作，学员甲临场调整不影响学员乙；
  3. 带 `condition` 的测评增改删、同名同单位不同条件绝不合并、SQLite 旧结构升级迁移验证；
  4. 可逆别名预览、跨单位拦截（409）、防链式传递（409）、绑定归并对比与删除还原；
  5. 阶段训练摘要候选聚合（单次展示单次、两次同条件客观差值、缺失不补零）、未成年默认接收对象校验、摘要保存与回查、跨馆越权拦截（403）。

---

## Stage 2 · Web 教练端与微信小程序端 UX 升级（Antigravity 负责）

### 1. 微信小程序教练工作台（`miniprogram/pages/coach/`）
- **半私教 2–3 人快捷切换与防串档**：名单页可点「+ 本节」固定 1–3 名在练学员；详情页顶部吸顶强色块栏常驻显示当前学员姓名 + 本节学员快捷切换胶囊，切人前自动同步或确认防丢。
- **练前上次关键表现总览**：无论有无排课，顶部即可回看上次训练关键表现与近期测评（含条件）。
- **无计划临场直记 + 有计划临场加记 + 带条件测评**：
  - 无计划日直接展示「+ 临场记动作」与「+ 记专项测试」；
  - 动作输入置顶该学员历史动作名，支持单条关键表现（不强制逐组）或逐组，支持暂存与一键确认生效；
  - 专项测试支持置顶历史项目、快捷单位胶囊、测试条件与备注，实时回显同条件上次值；
  - 有计划日明确区分计划目标与实际值，并提供「+ 临场加记动作」。
- **手机端阶段训练摘要**：选日期段 → 勾选可比记录 → 填写教练解释与下阶段建议 → 核对接收对象（未成年高亮提示）→ 确认保存并一键复制私发微信。

### 2. Web 教练端（`web-coach/`）
- 学员档案补齐「未成年学员」开关与默认接收对象（`家长/监护人` / `学员本人`）。
- 测评面板补齐 `测试条件` 与 `备注` 输入及按条件独立分组展示。
- 日排课/执行区清晰标识 `临场记录` 并支持无计划日临场直记与有计划临场加记。
- 新增「动作与测试别名」管理面板（绑定前双边实绩预览、同单位校验、一键解除可逆还原）。
- 新增「阶段训练摘要」对话框（选区间与可比记录、填教练解释与下阶段建议、确认接收对象、一键复制私发微信并查看历史摘要）。

### 3. 小程序学员端去「战报」化与未成年保护
- 将 `share-poster`、`today`、`workout-complete`、`canvas-charts.ts` 中全部「战报」文案统一改为「训练总结 / 训练记录卡」。
- 未成年学员（`isMinor === true`）默认隐藏记录卡对外分享按钮，严守默认不公开、不自动分享。

---

## 验收门禁
1. `npm.cmd run typecheck`、`npm.cmd run build` 零报错。
2. `npm.cmd run verify:all` 全量套件通过（14/14 含新增 `verify-v24-floor`）+ 微信原生 `wcc.exe`/`wcsc.exe` 编译通过。
3. 隔离合成库 `agent-desktop` 实测验收通过，零污染 `data/studio.sqlite` 与暂缓的 `TASK-021` 文件。

---

## Stage 1 交接记录（2026-12-23 · Codex）

### 实现与接口

- SQLite 与 PostgreSQL 升至 23 表，健康检查与启动器使用 API 2.4。SQLite 升级前用 `VACUUM INTO` 备份，在事务中重建测评表、索引并检查外键。PostgreSQL 将旧数据快照保存在私有 schema，按现有主键决定是否重建。V1 迁移保留原库备份。Docker 运行层通过 `server/*.mjs` 包含新增的 `floor.mjs`、`aliases.mjs`、`stage-summary.mjs`。
- 以下接口共用 `/api/coach` 和 `/api/mp/coach` 两个前缀，分别沿用 Cookie 和教练 Bearer。学员权限沿用主责、同馆显式代课、馆长范围。
- `POST /adhoc/save` 使用 `AdHocSaveRequest → AdHocSaveResponse`。暂存返回 `{plan,workout,feedback:null}`，确认直接生成教练反馈并返回 `feedback/newPrs/weeklyRing/streakWeeks`。直记按当天完整 `entries` 提交，单条备注在 `item.cue`，整课备注和 RPE 确认时提交。临场项 `adHoc=true`、`qty=0` 表示没有处方目标，实绩只读 `workout.setLogs` 或 `feedback.setLogs`。
- `POST /floor/append` 使用 `FloorAppendRequest → FloorProgressResponse`，提交 `{student,day,entry}`。两种临场写入均建议携带 `plan: plan.id`、`rev: plan.rev`、`workoutRev: workout.rev`，首记可传 `null,0,0`。成功后替换本地计划与进度，409 时刷新。原 `workout/feedback` 接口的 `rev` 仍是进度版本。
- 三端 `day` 均返回 `plan.kind`。手机教练名单的每位学员及详情页返回 `RecentRecords` 的三个字段。学员 `mp/me` 和 `mp/session-summary` 返回 `isMinor`。周环的 `completedSets` 含实际加记，`setPct` 仅用 `completedTargets / plannedSets`，临场组不改变处方完成率。
- `GET /assessments/history` 和 `POST /assessments/{create,update,delete}` 支持 `condition/note`。增改删使用原名和条件，建议更新、删除带 `expectedScore/expectedNote`。前端按项目、单位、条件分组。统计、个人报告、周期复盘均带条件及备注。
- `GET /aliases` 返回 `{aliases}`，`GET /aliases/preview` 返回 `AliasPreview`，`POST /aliases/{set,delete}` 仅改变本馆映射。预览按全馆单位检查冲突，实绩仅展示授权范围。归并读取保留原名，历史计划和测评不改写。
- `GET /stage-summary/candidates` 返回 `StageSummaryCandidatesResponse`。动作按日取每种实测单位的最高值，负重保留原 kg/lb 与该组次数，计次、计时各自比较。测评按同单位同条件取首末值。缺失不补零。单条记录仅展示结果。创建时传回候选原始 `key`，`POST /stage-summary/create` 使用 `StageSummaryRequest → StageSummary`，相同教练重复提交同一内容复用快照。`GET /stage-summary/list?student=` 返回 `{summaries}`，`POST /stage-summary/delete` 使用 `{id,student}`。
- 阶段摘要未成年默认接收人为监护人，档案可显式指定。创建必须明确传 `recipient`。服务端只保存文本，不外发。Stage 2 需核对接收对象、支持手动复制，按未成年标记默认隐藏对外分享入口。

### 验证与边界

- 串行执行 `npm.cmd run typecheck`（Web 和小程序）、`npm.cmd run build`、`npm.cmd run verify:all` 均通过。14/14 套件通过，含新增 `verify-v24-floor`。微信 `wcc.exe` 与 `wcsc.exe` 各编译 7 页和 3 个组件，退出码均为 0。双端类型镜像逐字节一致。
- 隔离 SQLite 合成库覆盖旧表备份、连续启动、同日不同条件、临场进度保留、代课与跨馆 403、统计与周期复盘、别名撤销及摘要快照。额外用临时 PGlite 运行 PostgreSQL V2.3 升级两次、校验备份与新主键，并跑通 V2.4 专项 HTTP 用例。未连接独立 PostgreSQL 服务或生产库，未运行 Docker 镜像。
- 仅完成 Stage 1。未调整 UI、暂缓视频实现或活库，未提交或推送。Stage 2 页面接入、未成年分享控制与隔离库桌面交互验收仍待完成。

## Stage 2 交接记录（2026-12-23 · Antigravity）

- **Web 教练端**：
  - `web-coach/profile-panel.tsx`：补齐「未成年学员」开关与「摘要默认接收对象」（未成年自动默认监护人），并在学员摘要条显示「未成年」标识。
  - `web-coach/assessment-panel.tsx`、`web-coach/personal-report.tsx`：补齐「测试条件（`condition`）」与「备注（`note`）」录入、修正与删除，历史分组与个人报告图表严格按 `metric + unit + condition` 隔离，不同条件绝不合并。
  - `web-coach/components/day-editor.tsx`、`web-coach/components/workout-recorder.tsx`：清晰区分「临场记录（无预设目标）」与「已发布处方计划」；无计划日提供「+ 无计划直接记录」（支持自由动作名、单条关键表现、暂存练中与确认生效）；有计划日提供「+ 临场加记动作」且不改动原计划处方。
  - 新增 `web-coach/components/alias-manager.tsx`（本馆动作与测评可逆别名管理：双边实绩与单位冲突预览、确认绑定与一键解除）及 `web-coach/components/stage-summary-dialog.tsx`（区间可比记录筛选、未成年默认监护人提示、教练解释与下阶段建议、人工确认后一键复制私发微信及历史摘要回查），并在 `web-coach/app.tsx` 与 `web-coach/style.css` 接入。
- **微信小程序端**：
  - `miniprogram/pages/coach/index.{ts,wxml,wxss}`：落地半私教 1–3 人「本节在练」固定与吸顶防串档快切栏、练前「上次关键表现」折叠卡、无计划日「+ 临场记动作」与有计划日「+ 临场加记动作」、带测试条件的「+ 记专项测试」（置顶历史项目一键复用）、手机端「阶段摘要」生成与一键复制发微信。
  - `miniprogram/components/share-poster/`、`pages/workout-complete/`、`pages/today/`、`utils/canvas-charts.ts`、`utils/navigation.ts`、`utils/api.ts`、`server/server-core.mjs`：全端 UI 彻底去除「战报」文案改为「训练总结 / 训练记录卡」；透传 `isMinor`，未成年学员默认隐藏记录卡对外转发入口；兼容 `adhoc` 计划的 `plannedSets === 0` 展示。
- **验证结果**：
  - `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 全量 **14/14** 通过（含新增手机教练端半私教快切/临场直记/带条件测评/阶段摘要回归），微信原生 `wcc.exe` 与 `wcsc.exe` 编译 7 页 + 3 组件退出码 0。
  - 隔离合成库 `agent-desktop` V2.4 实测通过：无计划临场直记生效、未成年阶段摘要默认监护人提示与不同条件纵跳严格分离、可逆别名双边预览正常、UIA 交互控件 0 未命名；临时目录已自动清理，未触碰 `data/studio.sqlite` 与暂缓的 `TASK-021` 文件。
- **当前状态**：改动保留在本地工作区，尚未 `git commit` / `push`、部署 Render 或上传微信体验版（待用户确认后发版）。
