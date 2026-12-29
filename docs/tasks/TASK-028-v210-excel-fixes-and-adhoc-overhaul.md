# TASK-028 · Bodywork V2.10 Excel 遗留问题清零与临场速记全面升级

- **状态**：已完成 ✅（需求经 `$grilling` 2 轮 14 题 Q1–Q14 锁定；方案经 Codex `gpt-6.3-astra (high)` 强制对抗性审校；阶段 1/2A/2B/3/4 全部验收通过，待用户审阅后另行授权提交与发版）
- **前置审校记录**：[V2.10 方案总览对抗性审校 (Codex gpt-6.3-astra)](t3-thread://v2/58b312fe-6d84-458c-bbaf-0466639f7b6b/thread:delegated-task:command%3Amcp%3Aa21feb78-8558-4c60-9270-1b4dee35b413%3Adelegate-task%3Av210-plan-review-astra-20261229)（结论：**修订后通过**；已吸收全部 7 项 P0、10 项 P1、6 项 P2 与 Q15–Q21 定案）
- **多模型串行协同分工（严禁并行写同一工作目录，严禁使用 `gpt-6-luna`）**：
  - **总协调与终审（Antigravity `Gemini 4 Neon`）**：需求收敛、任务单定案、阶段衔接核验与最终交付汇总。
  - **阶段 1（Codex `gpt-6.2-sol`, `high` · 已完成 ✅）**：双库迁移、统一训练日状态机、非破坏性重开、无主键复用临场撤销、服务端权威预填与结课裁剪、临场结构变异、`plan→template` 转换、`kg` 1 位小数兼容校验、带封面教练目录、`shared/` 共享推断与分组算法、以及双库专项回归 `tests/verify-v210-floor-reopen.mjs`。
  - **阶段 2A（Codex `gpt-6.3-astra`, `high` · 已按用户要求由 6.3 接替 6.2-sol）**：小程序同步引擎竞态封口（P0-7）、教练工作台核心逻辑与页面（临场全功能、重开与放弃重开、空日沿用/套模板、结课防呆与自动勾选保护、选动作器分页/封面/视频预览/自由命名修复、排课三项破坏性 Bug 修复）及 `tests/verify-v27-coach-sync.mjs` / `tests/verify-v22-mobile.mjs` 更新。
  - **阶段 2B（WorkBuddy `minimax-m4`, `thought_level: "medium"`）**：Web 教练端临场速记持平与全部 Excel 遗留修补（`<Library>` 封面与多选接入、全套 `floor/mutate` 与重开/另存模板、`/api/replace-exercise` 接入解决 409、修复展开态重挂折叠、修复 `kg` 1 位小数与体重 `step="0.1"`、协管筛选与周历顺延修补），以及小程序临场交互/视觉细节精修（封面缩略图与视频弹层、超级组成组视觉、手动休息按钮、次数/秒数大步进、`<scroll-view>` 与软键盘防遮挡）。
  - **阶段 3（WorkBuddy 国际版 DeepSeek `workbuddy_ai` `deepseek-v4.1-flash`，额度用尽切 `workbuddy_cn`）**：全量确定性测试（`typecheck`、`build`、`verify:all`、`verify-exercise-media.mjs`）执行、边界核查与日志审计。
  - **阶段 4（Codex `gpt-6.1-terra`, `medium`）**：Web 桌面与 390px 窄屏 + 小程序预览态 UI/交互视觉验收。

---

## 一、硬红线与显式非目标（Explicit Non-Goals）

1. **严禁触碰活库** `data/studio.sqlite`。所有测试仅在独立 `.tmp-verify-*` 临时目录与合成数据中执行。
2. **严禁覆盖或回退未提交工作**：工作区现有的 `TASK-021`（动作视频本地预览：`web-coach/library.tsx`、`miniprogram/pages/exercise-detail/*`、`miniprogram/utils/api.ts`、`tests/verify-exercise-media.mjs`、`tools/`）与 `TASK-027`（预约体验优化：`miniprogram/pages/coach/*`、`miniprogram/pages/progress/*`、`tests/verify-m3-miniprogram.mjs`、`tests/verify-v27-coach-sync.mjs`）必须在其现状基础上增量演进，绝不回退。
3. **显式非目标**：
   - 不在小程序「排课编排」新建重型编辑器（逐组 `setTargets` 编辑器、超级组创建器、多周周期模板编辑器），仅修复 3 个破坏性 Bug（见三.6）。
   - 不恢复学员端 `pages/today` 打卡；不引入 AI/LLM、站内私信、CSV 导入、trial 或雷达图。
   - 不执行 `git commit`、`git push`、Render 上云部署或微信体验版上传（待用户最终审阅后另行授权）。
4. **双库一致性**：`server/schema.mjs` 保持 25 张表，`pg.replaceAll('SERIAL','INTEGER').replaceAll('JSONB','TEXT').replaceAll('BIGINT','INTEGER') === sqlite` 严格成立，SQLite 与 PostgreSQL 同步支持全新初始化、旧库升级、重复启动与失败回滚。

---

## 二、吸收 Codex `gpt-6.3-astra` 审校意见后的核心架构定案（7 P0 + 10 P1 + Q15–Q21）

### 1. 非破坏性重开机制（根治 P0-1 / P0-2 / P0-3 / P0-4 / P1-6 / Q15 / Q16 / Q17）
- **核心设计：重开期间保留原 `feedback` 与原 `plans` 完全不动，在 `workout_progress` 中建立受 `reopenToken` 隔离的工作副本；重新结课时原子更新原 `feedback` 行（保持 `feedback.id` 不变）**。
- **双库结构增量（仍 25 表，无表重建）**：
  - `plans` 新增可空列：`instance_id TEXT`（每次新插入 `plans` 写入 `randomUUID()`）。
  - `workout_progress` 新增可空列：`reopen_meta ${json}`（SQLite `TEXT` / PG `JSONB`）。
  - `feedback` 新增列：`coach_note TEXT NOT NULL DEFAULT ''` 与 `submit_id TEXT`。
  - `db-sqlite.mjs`：上述任意缺列均先 `VACUUM INTO` 备份再在 `BEGIN IMMEDIATE` 中 `ALTER TABLE` 并校验 `PRAGMA foreign_key_check`。
  - `db-postgres.mjs`：在 `postgresInitialization()` 事务内 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS ...`（幂等）。
- **统一训练日状态机 `resolveDayState(db, studentId, day)`**：
  - 返回 `{ phase: 'empty' | 'scheduled' | 'in_progress' | 'completed' | 'reopened', latestPlan, feedback, workout, draft, reopenMeta }`。
  - 当 `latestPlan` 存在对应 `feedback` 且 `workout_progress` 上存在非空 `reopen_meta` 时，`phase === 'reopened'`。
  - **为什么零副作用**：
    - `plans` 在重开编辑中不插入新 `rev` 行，`MAX(rev)` 仍指向原 `latestPlan`，因此所有统计/分析/总结/预约/周历/学员端 `GET /api/mp/*` 自动继续读取原 `feedback`（**Q15 自动满足**，且教练中途关机/离职绝不丢失历史记录、绝不破坏 PR/Streak/月度课量，**P0-2 彻底根治**）。
    - `POST /api/coach/feedback/reopen` 生成全新的 `reopenToken = randomUUID()` 写入 `reopen_meta = { reopenToken, origFeedbackId, origPlanId, items, kind, rpe, note, coachNote, origSource, origSubmittedAt, origPainFlags, origSetRpes, reopenedBy, reopenedAt }`，并从 `feedback.set_logs`（或旧 V1 `createInitialSetLogs(items, null, feedback.sets)`，保证重量/次数仍为 `null` 不造假容量）还原 `workout_progress(plan = latestPlan.id, rev = 1, set_logs, source = 'coach', reopen_meta)`。
    - 重开编辑期间，教练端读取 `GET /api/day` / `GET /api/mp/coach/day` 时，若 `phase === 'reopened'`，返回 `plan = { ...latestPlan, items: reopenMeta.items }`, `workout = { plan: latestPlan.id, rev: progress.rev, setLogs, source: 'coach', reopenToken, reopened: true, reopenDraft: { rpe, coachNote, adhocNote } }`, `feedback = null`（**严禁把内部 `reopen_meta` 全量透给学员端**；学员端 `GET /api/mp/day` 仍返回原 `feedback`）。
    - **P0-1 离线旧缓存防覆盖**：`phase === 'reopened'` 时，**一切写接口**（`coach/workout`、`floor/append`、`floor/mutate`、`replace-exercise`、`coach/feedback`、`feedback/reopen-cancel`）**强制校验 `body.reopenToken === reopenMeta.reopenToken` 且 `rev` 匹配**，否则一律返回 `409 该训练已重新打开，请刷新核对最新记录`。任何重开前的离线旧缓存都不具备该随机 `reopenToken`，绝对无法覆盖重开记录！
    - **P0-3 全局写入口封口**：`phase === 'reopened'` 时，`mp/workout`、`mp/feedback`、`publish`、`reschedule`（含 `cascade` 源日期与被挤占日期）、`adhoc/save`、`cancel_adhoc`、`draft`、`draft/delete` 全部返回 `409`；`replace-exercise` 仅走重开工作副本原位替换分支（不写 `drafts`）。
    - 重开期间的结构操作（`floor/append`、`floor/mutate`、`replace-exercise`）：直接更新 `reopen_meta.items` 与 `workout_progress.set_logs` 并递增 `workout_progress.rev`（校验 `workoutRev` 与 `reopenToken`），不修改原 `plans` 行与原 `feedback` 行。
    - **Q16 放弃修改恢复原记录（`POST /api/coach/feedback/reopen-cancel` & `/api/mp/coach/feedback/reopen-cancel`）**：校验 `requireStudent`、`reopenToken`、`workoutRev`，直接 `DELETE FROM workout_progress WHERE plan = ?`——原 `plans`、`feedback`、`bookings`、`feedback_attributions` 毫发无损，100% 无损恢复（哪怕原 V1 反馈是 0 完成组也可无损恢复）。
    - **重新结课提交（`POST /api/coach/feedback` 携带 `reopenToken`）**：
      1. 单事务内校验 `reopenToken`、`rev === progress.rev`、`origFeedbackId === feedback.id`；
      2. 若存在 `adHoc: true` 动作，执行 Q13 裁剪；
      3. 若最终 `items` 与原 `latestPlan.items` 不同，插入一条新的 `plans` 行 `P_final`（`rev = max(plans.rev, draft?.rev ?? 0) + 1`, `instance_id = randomUUID()`）；否则复用 `P_final = latestPlan`；
      4. 合并保留原 `origSetRpes`（按稳定 `exercise.id + setIndex` 还原未改删组的单组 RPE）；
      5. **原位 `UPDATE feedback SET plan = ?, rpe = ?, note = ?, coach_note = ?, sets = ?, set_logs = ?, submit_id = ? WHERE id = ?`**——**`feedback.id`、`source`、`pain_flags`、`submitted_at`、`bookings.feedback_id` 与 `feedback_attributions` 100% 保持原样不解绑不漂移（P0-4 彻底杜绝）！**
      6. `DELETE FROM workout_progress WHERE plan = ?`；
      7. 对 `scheduled` 计划，原学员 `feedback.note` 与 `pain_flags` 严禁被教练覆盖，教练备注写入独立 `coach_note`（同时保留既有 `verify-v21-training.mjs:131` 对 scheduled 传 `note` 返回 400 的断言）；`adhoc` 计划同时兼容 `note` 与 `coachNote`。

### 2. 无主键复用的临场撤销（根治 P0-5 / Q9）
- `floor/mutate` 新增 `op: 'cancel_adhoc'`（及 `op: 'remove_exercise'` 在 `plan.kind === 'adhoc' && items.length === 1` 时仅当显式传 `confirmCancel: true` 才放行撤销，未传时保持原有 `409 至少保留 1 个临场动作...` 兼容 `verify-v27-floor.mjs:279-283`！）。
- 前置校验：`phase === 'in_progress'`（绝非 `completed` / `reopened`）、`plan.kind === 'adhoc'`、无任何历史 `feedback`、严格匹配 `plan` / `rev` / `workoutRev`（及可选 `planInstanceId`）。
- **防止 SQLite `plans.id` 复用**：
  - `server/db-sqlite.mjs` 在 `ops` 中提供 `insertPlan(owner, day, rev, items, kind)` 与 `recordDeletedPlanHighWater(maxDeletedId)`：
    - 删除前在同事务内把 `PRAGMA user_version` 推进到 `Math.max(currentUserVersion, maxDeletedPlanId)`（已实测 `node:sqlite` 中 `PRAGMA user_version` 完全受事务回滚与提交保护）；
    - 后续每次 `insertPlan` 时若 `user_version > COALESCE(MAX(id), 0)`，显式指定 `id = user_version + 1` 插入 `plans`（PostgreSQL `SERIAL` 原生单调不复用，`insertPlan` 直接 `INSERT ... RETURNING id`）；
    - 同时每条新 `plans` 写入 `instance_id = randomUUID()`；双端在 `workout` / `floor/*` / `feedback` 携带 `planInstanceId` 时服务端严格校验 `plan.instance_id === body.planInstanceId`（不匹配返回 409）。
- 仅删除 `(student, day)` 下 `kind='adhoc'` 的 `workout_progress` 与 `plans` 行，**绝不触碰 `drafts`、自定义动作、预约、测评**；返回独立的 `FloorCancelResponse: { cancelled: true, plan: null, workout: null, feedback: null }`（客户端走独立取消分支，彻底清理该桶的离线缓存、计时器、焦点，并重新加载当天状态以展示已有草稿）。

### 3. 服务端权威预填 & 防假成绩自动勾选（根治 P0-6 / P1-1 / Q3 / Q7 / Q8 / Q13 / Q18 / Q20）
- **优先级锁定（Q20）**：手动指定组数 > 来源结构（沿用上次课 / 套用模板） > 历史有效组数（1–30 组） > 默认 **3 组**。
- **服务端权威批量预填（P1-1）**：
  - `POST /api/coach/adhoc/save` 与 `POST /api/coach/floor/append` 支持 `prefill?: boolean`（以及单条 `entry.sets?: number` 指定组数）与独立快速开练入口 `POST /api/coach/floor/start-from`（映射 `/api/mp/coach/floor/start-from`，支持 `{ student, day, mode: 'last_session' | 'template', templateId? }`，允许单次载入最多 50 个动作，不受单次加记 30 动作截断！）：
    - 事务内批量查询一次目标动作在 `day` 之前的历史（复用 `exercise_aliases` 别名归并，按 `(canonicalName, unit)` 精确分桶，绝不跨 `次`/`秒` 覆盖；同一日重复动作只取最新那次的有效组并上限 30 组）；
    - 跨 `kg`/`lb` 实绩按真实系数换算并四舍五入到 1 位小数；跨 `负重`/`自重` 不自动跨类型套用；
    - 无历史且为全自重白名单动作（`isFullBodyweightExercise`）时预填学员 `bodyWeightKg`（`kg`），其余留空 `null`；
    - **所有预填组一律 `done: false`、不继承历史单组 RPE，且标记 `prefilled: true`**（或在 `SetLogEntry` / `workout` 中追踪区分系统预填 vs 用户手填）。
  - 同时，客户端显式传入 `setLogs` 时保留客户端输入不覆盖（向后兼容全部 V2.4/V2.7 调用与测试）。
- **防假成绩自动勾选（P0-6 / Q18）**：
  - `SetLogEntry` 无需污染历史结构：客户端在当前编辑桶内显式追踪 `userEditedSetKeys`（并在 `workout_progress` 内或随 `setLogs` 保持纯数据语义：`prefilled` 不计入已编辑；只有用户主动输入重量/次数或步进改动过的未完成组才记为 `userEdited`）；**纯自动预填、自动体重或预设处方组绝对不得触发「自动勾选并结课」**！
  - 清空实绩后不重新触发自动预填；已有勾选的空白组保持兼容原有计次口径不推算容量。

### 4. 结课裁剪与重试幂等（根治 P1-2 / Q13）
- 裁剪完全放在 `POST /api/coach/feedback` 服务端单事务内（传入可选 `trimAdhoc?: boolean` 与 `clientRequestId?: string`）：
  1. 先查当日是否已有 `feedback` 且 `body.clientRequestId && existing.submit_id === body.clientRequestId` → **直接幂等返回已提交结果**（彻底解决裁剪生成新 `plan.id` 后断网重试误报 409！）；
  2. 校验权限、计划身份、版本、重开令牌及维度；确认至少 1 组 `done: true`；
  3. 当 `trimAdhoc === true` 时，仅处理 `item.adHoc === true` 的动作：
     - 保留所有 `done: true` 组（以及用户已编辑的非空白组；裁剪未勾选的空白/仅预填多余组）；
     - 若某 `adHoc` 动作 0 组完成，移除该动作并清理其 `groupId` 残余孤立成员（恢复 `normal`）；
     - 严禁裁剪任何非 `adHoc` 动作及其原处方组或加练组；
     - 确认裁剪后至少保留 1 个动作且 ≥1 组完成；若结构有变，插入新 `plans` 快照（`rev = max + 1`）并写入 `feedback`（带 `submit_id = clientRequestId`）。
- 前端在提交前做预检测：
  - 若 `0` 组勾选且有用户手填组 → 弹窗询问「检测到 N 组已填实绩但未勾选，是否自动勾选并结课？」；
  - 若 `0` 组勾选且无用户手填组 → 禁用「结束训练」按钮；
  - 若存在 0 组完成的临场动作 → 弹窗列明「将忽略未完成的临场动作：X、Y」确认后再传 `trimAdhoc: true` 与稳定 `clientRequestId` 提交。

### 5. 临场结构变异、`plan→template` 与统一推断（P1-3 / P1-4 / P1-5 / P2-1 / P2-3 / Q4 / Q10 / Q11 / Q14）
- **`floor/mutate` 扩展操作**（全部严校 `plan / rev / workoutRev`、`reopenToken`（重开时）、`exerciseId`，严禁修改非 `adHoc` 动作的处方/组合/备注）：
  - `rename_exercise`：仅 `adHoc: true`；校验新 `name`（1–60 字），可选 `muscles`（仅新增本馆自定义动作时写入，`ON CONFLICT DO NOTHING` 不覆盖已有动作标签），保留 `item.id` 与 `setLogs`；若跨 `unit`（`次↔秒`）或 `loadUnit`（`负重↔自重`）要求显式传入布尔值 `resetLogs`（`次↔秒` 有实绩时 `resetLogs` 须明确确认，防把 60 秒误存 60 次）；`kg↔lb` 做真实逐组换算；返回最新 `previousPerformances` 与 `latestE1rms`。
  - `update_exercise`：仅 `adHoc: true`；可改 `cue`（0–120 字）、`restSec`（`null | 0..1800`）、`unit`、`loadUnit`（同上校验 `resetLogs` 与 `kg↔lb` 换算）。
  - `move_exercise`：仅 `adHoc: true`；在混合课中限制仅在尾部 `adHoc` 区间内移动；移动含 `groupId` 超级组/复合组时**整块原子移动**，绝不插入其他组合内部、绝不拆分组合；同步重排 `items` 与 `setLogs`。
  - `set_group`：仅作用于相邻且全部为 `adHoc: true` 的动作；`method: 'superset' | 'compound'` 时服务端生成全新不碰撞的 `groupId`；`method: 'normal'` 时解除并自动清理任何孤立单成员。
  - `floorEntry`（`adhoc/save` / `floor/append`）：允许透传校验合法的 `method`、`groupId`、`restSec`；同时清理 `workout_progress` 中残留的 `entry.rpe` 确保 `saveWorkout` 幂等比较一致；`adhoc/save` 若 `loadUnit === '自重'` 且 `load` 非空不再混写；修复 `adhoc/save` 传入空白 `entries: [{ name }]` + `confirm: true` 合成假完成组的 Bug（仅在有显式实绩或明确 `setLogs` 时允许 `confirm: true`）。
- **独立 `plan → template` 转换（P1-3 / Q11）**：
  - `POST /api/coach/templates/create`（含 `/api/mp/coach/templates/create`）新增可选 `source?: 'draft' | 'plan'`（默认 `'draft'` 保向后兼容）与 `includeLoad?: boolean`（默认 `false`），`source === 'plan'` 时从服务器最新计划 + 进度/反馈（校验 `plan` / `feedbackId`）转换：
    - 包含原处方动作（按 `plannedSets ?? sets` + 仅纳入已完成的额外加练组）与有实绩/非纯空白的临场动作（跳过纯 0 实绩空壳临场动作，除非全课均无完成组时按动作结构转）；
    - 移除 `adHoc`、`plannedSets`；`qty` 取已完成有效次数/秒数（缺失时计次默认 `10`、计时默认 `30`），严禁写入 `qty: 0`；
    - `includeLoad: false` 清空动作级与逐组重量；`includeLoad: true` 仅取已完成真实重量（绝不把 kg 写入 `%1RM`；同动作混有 kg/lb 时统一换算为动作主单位）；
    - 保留合法相邻 `method` / `groupId` / `restSec` / `cue`，重新生成动作 `id` 并过 `normalizePlanItems`。
- **共享模块（`shared/` 与 `miniprogram/utils/` 逐字节同步）**：
  - `shared/strength-calc.ts`（或新增 `shared/exercise-rules.ts` 并镜像到 `miniprogram/utils/`，同步更新 `Dockerfile` 如新增文件——**优先直接放在既有 `shared/strength-calc.ts` 避免新增文件路径配置风险！**）新增：
    - `inferLoadUnit(name, equipment)` & `inferExerciseUnit(name)`：按「精确有氧器械（跑步机/椭圆机/登阶机/动感单车/划船机/风阻单车/登山机）→ 已知力量器械纠偏（倒蹬机/坐姿臂屈伸机/哈克机/腿举机等）→ 明确负重器械关键词 → 明确自重/计时关键词 → 保守默认」顺序，杜绝裸字 `机` 误判。
    - `moveExerciseBlock(items, index, delta)` & `cleanupBrokenGroups(items)`：抽离自 `prescription-editor.tsx`，供后端、Web、小程序排课统一防拆组与清理孤立/不相邻组合。
- **全链路 `kg` 精度与历史兼容（P1-7 / Q14）**：
  - 客户端所有训练负重 `kg` 输入实时限制最多 1 位小数，快捷步进 `0.5 kg`（小程序专注卡保留 `±0.5`/`±2.5`，小程序排课新增 `±0.5` 步进与实时 1 位小数限制；Web 输入框 `step="0.1"` 防 `<form>` `stepMismatch` 误拒 `42.3`，或配合自定义 `±0.5` 步进按钮，不再让 `parseLoadInput` 保留 2 位小数）；
  - 服务端 `strength.mjs` / `floor.mjs`：对新写入的 `kg` 数值在校验 `[0, 2000]` 范围后统一 `roundTo(value, 1)`；`lb` 保留 2 位小数兼容防往返换算损耗，`%1RM` 保持原精度；读取历史 2 位小数反馈、重开未修改组与幂等比较保持无损兼容；
  - 学员体重 `weightKg` 双端与服务端统一 `20–300`、`0.1 kg` 精度（修复 Web `app.tsx` `step="0.5"` 挡住 `65.3` 与 MP `20–250` 不一致）。
- **带封面教练目录（P2-1 / Q2）**：
  - `server-core.mjs` 启动时基于已注入 `media.index` 预览前缀的 `exercises` 数组投影生成 `coachCatalog`：`{ id, name, en, muscles, equipment, category, poster, video, preview }` 及对应 `coachCatalogVersion`；继续支持 `?version=` 返回 `catalog: null` + 实时 `customExercises` 与 gzip；同步对齐 `server-postgres.mjs:13` 默认 `dataDir`（如有 `DATA_DIR` 沿用，默认 `path.join(root, 'data')`）。
  - Web `library.tsx`：给置顶快捷动作补匹配封面或稳定占位样式，`<img className="move-thumb">` 加 `referrerPolicy="no-referrer"`，不再等待 `/exercise-media/index.json` 1.5s 超时才渲染 `row.poster`（先显 `poster`，本地 `preview` 到达后升级）；完整保留 `TASK-021` 播放器与回退逻辑。
  - 小程序选动作器：本地分页（每页 30 条 +「显示 X / 共 Y 项 · 加载更多」）、搜 `name/en/muscles/equipment/group`、每行显示 `<image lazy-load>` 封面（拼接 `apiBaseUrl + preview + '.webp'` → `poster` → 占位图标，防死循环 `onError`）、点封面打开选动作器内 `<video>` 预览浮层且保留已多选与滚动位、未处理的自由搜索文本在已有选中项时提供清晰「同时加入自由名称」入口不再静默丢弃。

### 6. 双端并发与 Excel 其余缺陷收口（P0-7 / P1-8 / P1-9 / P2-5）
- **小程序同步引擎（`miniprogram/pages/coach/sync-store.ts` + `index.ts`）**：
  - `runStructural()` 在第一个 `await` 之前**同步获取结构锁**并在 `finally` 释放，杜绝双击并发加组；
  - 后台轮询记录发出时的桶 key 与写入代次，旧响应不得覆盖新结构；
  - 所有结构变更、改名、改属性、调序、分组、撤销、结课、重开、放弃重开、另存模板全部串行入队，弹窗前冻结目标 `(planId, exerciseId, setIndex)` 确认后再核对；
  - 切人/切馆后的迟到响应仅更新原有效桶，严禁污染当前激活页面；
  - 离线缓存记录 `planInstanceId` 与 `reopenToken`，重开/撤销后旧缓存自动进 `plan_changed` 禁止自动覆盖。
- **小程序排课 3 项破坏性 Bug 修复（P1-9）**：
  1. `moveDraftItem`/`removeDraftItem` 复用 `moveExerciseBlock`/`cleanupBrokenGroups` 并刷新 `structureBadges`；
  2. 修改 `qtyText`/`loadText`/`rpeText` 及步进、切 `自重` 时同步更新对应 `setTargets` 列（保留其他列/热身/Tempo/restSec，空串和 `20.` 中间态不误覆盖）；
  3. 周期周数校验改为 `2–52`；`shiftIndex`/`shiftMode` 在 `started` 变化时同步钳位；在排课页也提供调期入口。
- **Web 端持平与缺陷收口（P1-8 / P2-5 / Q5）**：
  - `DayEditor` 将 `WorkoutRecorder` 展开状态按 `(sid, day)` 提升到父级（保留按 `plan.id` 重建内部 `logs` 状态，杜绝崩溃与每次操作自动折叠！）；
  - `DayEditor` 在 `hasFloorOverlay` 或 `isAdhoc` 时摘要栏与执行区以 `state.plan.items` 为准，`draft.rev < plan.rev` 不显示为「草稿未发布」，但 `draft.rev > plan.rev` 的真实新草稿仍清晰保留提示；
  - Web 端 `换动作` 接入 `POST /api/replace-exercise`（携带 `workoutRev`、`planInstanceId`、`reopenToken`），且 Web `GET /api/day` 与小程序一致返回 `latestE1rms`；
  - Web `WorkoutRecorder` 接入 `<Library>` 多选 + 自由命名 + 肌群标签 + 空日「沿用上次课 / 套用模板开练」+ 全部 `floor/mutate`（加组/删组/删动作/撤销/改名/改单位/改备注/调序/超级组）+ 重开与放弃重开 + 另存模板 + 超级组视觉分组 + `prescribedSet` 加练组提示修复 + 结课 RPE/教练备注与确认防呆；
  - Web `CodeButton` 修复 `initialCode` 变 `null` 清空旧态（防旧刷新覆盖新码）；Web 馆长「按教练筛选」包含 `substituteCoaches`（前端过滤、默认选中、预警跳转与服务端过滤统一）；Web 周历调期按钮改走 `openShiftDialog()`；MP `/api/mp/coach/me` 透出 `activeBindCode` 并在切换学员时正确回显/清空。

---

## 三、验收门禁与新增测试要求

1. **新增双库后端回归 `tests/verify-v210-floor-reopen.mjs`**（接入 `tests/verify-all.mjs`，同时跑 SQLite + PGlite 内存 PostgreSQL）：
   - 非破坏性重开全生命周期（重开 → 原统计/PR/预约归属不变 → 放弃重开无损恢复 → 再重开编辑/加动作/换动作 → 重新结课原子替换且 `feedback.id` / `bookings.feedback_id` / `feedback_attributions` 不漂移不重算 → 再次重开 → V1 无 `set_logs` 仅勾选 & 原单组 RPE & 原学员日志/疼痛保护）；
   - 重开态写入口封口（`mp/workout`、`mp/feedback`、`publish`、`reschedule` 含 `cascade`、`adhoc/save`、`cancel_adhoc`、`draft` 全部 409；旧无 `reopenToken` 写入返回 409）；
   - 撤销最后 1 个临场动作（未传 `confirmCancel` 仍 409、传 `confirmCancel: true` 成功清理并验证 SQLite 重建后 `plans.id` 严格递增不复用且 `planInstanceId` 不匹配 409）；
   - 服务端权威预填（历史有效组数、手动组数优先、`start-from` 沿用上次课/套模板、31+ 动作整课沿用、`kg↔lb` 换算、跨 `次/秒` 不误套、全自重带体重）；
   - 结课裁剪与 `clientRequestId` 断网重试幂等；
   - `floor/mutate` 新增 `rename_exercise`、`update_exercise`、`move_exercise`（混合课尾部约束 + 超级组整块移动）、`set_group`、原处方不可篡改；
   - `templates/create` `source: 'plan'`（`includeLoad: false/true`、无 `qty:0`、不把 kg 写进 `%1RM`、跨馆 403）；
   - `kg` 新输入 1 位小数 + 历史 2 位小数兼容、带封面 `/api/mp/coach/catalog` 缓存与 gzip、`activeBindCode` 透出、协管筛选与全权限越权隔离。
2. **同步更新既有回归并保持核心不变量**：
   - 按新契约审慎调整 `verify-v27-floor.mjs`、`verify-v27-coach-sync.mjs`、`verify-v22-mobile.mjs`、`verify-m1-pg-dockerfile.mjs`（同步 `X-Bodywork-API` 与 `launcher/launch.mjs`，如升级 API 版本号则三处一致更新），保留 `verify-v21-training.mjs`、`verify-v29-bookings-stats.mjs` 原不变量，并运行 `tests/verify-exercise-media.mjs` 验证未破坏 TASK-021。
3. **强制验收命令**：
   - `npm.cmd run typecheck`（Web + MP strict TS 零报错）
   - `npm.cmd run build`（零报错）
   - `npm.cmd run verify:all`（含全部套件 + 微信原生 `wcc.exe` & `wcsc.exe` 编译退出 0）
   - `node tests/verify-exercise-media.mjs`（退出 0）

---

## 四、交接记录

（各阶段完成后由对应执行者/协调者逐段追加：改动文件、实际执行的命令与结果、未解决问题与风险）


### 阶段 1 · 后端双库、核心状态机与共享契约（2026-12-29，Codex）

**交付范围**

- 保持 25 表，SQLite 缺列备份与事务迁移、PG 幂等迁移、SQLite 删除计划高水位及新计划实例 UUID。发布入口（含周期发布与批量发课）统一使用插入接口。
- 统一训练日状态、重开工作副本与旧版本封口、放弃重开原记录无损恢复、原位反馈重新结课（保留反馈 ID、提交时间、来源、疼痛、预约及反馈归属）。学员读取与统计在重开期间仍使用原反馈。
- 权威历史预填、整课沿用/套模板、临场撤销与裁剪及提交幂等、临场改名/属性/调序/分组、计划另存模板、Kg 精度、目录封面、绑定码和协管筛选已接入 Web 与移动教练共用 API。

**修改清单**

- 共享：`shared/types.ts`、`shared/strength-calc.ts` 及逐字节镜像 `miniprogram/utils/types.ts`、`miniprogram/utils/strength-calc.ts`。
- 后端：`server/schema.mjs`、`db-sqlite.mjs`、`db-postgres.mjs`、`server-postgres.mjs`、`server-core.mjs`、`workout.mjs`、`floor.mjs`、`strength.mjs`、`coach-tools.mjs`、`cycles.mjs`（周期发布也须走带实例 UUID 的计划插入接口）。沿用 Dockerfile 的 server/*.mjs 和 shared/ 拷贝规则，健康探针 API 版本维持 2.5。
- 回归：新增 `tests/verify-v210-floor-reopen.mjs` 并注册到 `verify-all.mjs`；更新 `verify-m1-pg-dockerfile.mjs`、`verify-v21-training.mjs`、`verify-v22-mobile.mjs`、`verify-v24-floor.mjs`、`verify-v27-floor.mjs`、`verify-v29-bookings-stats.mjs`。旧库测试显式构造旧结构，V2.9 预约/隐私测试改为按自然周周一创建周期、在被查询月份放入测评，修复随日期与跨月失效的测试夹具，原安全及业务断言保持。
- 未修改 Web/小程序页面源代码、TASK-021 与 TASK-027 的既有未提交实现、活库；未执行 commit/push/发布。

**实际验收**

- 两组共享镜像逐字节检查通过；`npm.cmd run typecheck` Web + MP 退出 0；`npm.cmd run build` 退出 0。
- `node tests/verify-v210-floor-reopen.mjs` → PASS sqlite、PASS pg（双库独立隔离、旧 schema 幂等迁移、非破坏性重开、预约/归属、历史小数、旧反馈、写入口封口、裁剪重试、结构、开练、目录 gzip 与权限等）。
- `npm.cmd run verify:all` → 19/19 套 PASS，`wcc.exe` / `wcsc.exe` 各 7 页 + 4 组件退出 0。
- TASK-021 独立媒体回归 `node tests/verify-exercise-media.mjs <.tmp-verify-media-临时目录>` 退出 0：PASS media playback, seeking, byte ranges and original fallback。该既有脚本要求传入包含三组媒体对的目录，直接无参数执行会在 withServer 的路径校验处退出；使用 TASK-021 已生成的三组本地样片/封面复制到独立临时目录测试，已清理临时目录。
- `git diff --check` 针对本阶段已修改的跟踪文件通过。

**阶段 2A / 2B 接口接力**

- 计划响应的实例 UUID 字段为 `plan.instanceId`（旧计划可为 null）；写入请求发送 `planInstanceId`。普通 `workout`/结课的 `rev` 为进度版本；结构操作使用 `rev: plan.rev` 和 `workoutRev: workout.rev ?? 0`。
- 重开 `POST /api/coach/feedback/reopen` / `/api/mp/coach/feedback/reopen`：`{ student, day, plan, planInstanceId?, feedbackId? }`，返回 `{ plan, workout, feedback: null }`。教练 day 读取同样形状，`workout.reopened`、`workout.reopenToken`、`workout.reopenDraft: { rpe, coachNote, adhocNote }` 可供界面编辑，重开工作副本的 `plan.id/rev` 保持原值，结构修改递增 workout.rev。所有可写重开接口随相应版本传 `reopenToken`。
- 放弃 `feedback/reopen-cancel` 传 `{ student, day, plan, planInstanceId?, workoutRev, reopenToken }`，返回 `{ cancelled: true }`，重新读取 day 取得恢复原反馈。临场撤销 `floor/mutate` `op:'cancel_adhoc'` 或最后动作 `remove_exercise` + `confirmCancel:true` 返回 `FloorCancelResponse`，清除当前缓存桶后重读 day。
- 开练 `floor/start-from` 传 `{ student, day, mode:'last_session'|'template', templateId? }`，空日支持 50 动作；`adhoc/save` / `floor/append` 传 `prefill:true` 与可选 `entry.sets`。预填 `SetLogEntry.prefilled` 与 `userEdited` 可在同步中保留，勾选与实绩是独立字段。
- 新结构操作按 `FloorMutationRequest` 发送 `exerciseIndex, exerciseId`；`rename_exercise` 传 `name, muscles?, unit?, loadUnit?, resetLogs?`；`update_exercise` 传可选 `cue, restSec, unit, loadUnit, resetLogs`；`move_exercise` 传 `delta: -1|1`；`set_group` 传 `method:'normal'|'superset'|'compound', exerciseIds`（相邻临场动作 ID 数组，含当前动作）。返回更新后 plan/workout、previousPerformances/latestE1rms。
- `replace-exercise` 新增可选 `workoutRev, planInstanceId, reopenToken`，重开和临场覆盖有完整状态返回，普通发布替换仍返回 rev，建议统一重读 day。重开结课与正常结课用 `coach/feedback`，携带稳定 `clientRequestId`、`trimAdhoc:true` 及教练 `coachNote`；scheduled 不传学员 note。重开结课由服务端自动执行临场裁剪并保留原反馈 ID，调用成功或重试后刷新当天。
- 另存模板 `templates/create` 传 `source:'plan', plan, feedbackId?, includeLoad?, name, student, day`，重开时另传令牌及进度版本；默认 source 为 draft。动作目录沿用 `catalogVersion` / `?version=` / gzip，行新增 id/en/poster/video/preview；preview 为相对 API 路径。MP roster 新增 `activeBindCode`。
- 后续主要工作为阶段 2A/2B 前端接线和用户交互验收。历史进度若没有预填/手填标记，服务端仍按显式非空成绩兼容读取；新客户端必须保留预填及手填标记。实际外部 PG 服务和生产数据未用于本次测试，PG 回归使用 PGlite。

### 阶段 2A · 微信小程序教练工作台与移动端回归（2026-12-29，Codex）

沿用本单已通过审校的 V2.10 方案与阶段 1 接口。所有改动均基于接手时的工作区，保留 TASK-027 预约与 TASK-021 视频预览改动。未修改服务端、共享模块、Web 源码或活库，未提交、推送、上传或发布。

**改动清单**

- `miniprogram/pages/coach/api.ts`、`sync-store.ts` 在第一次等待前获取结构锁。轮询和重新校验对照桶对象、键、编辑与结构代次和进度版本。离线记录包含计划实例、重开令牌和草稿信息，并额外检查动作结构，避免同一重开副本内调序后按旧下标覆盖。撤销和放弃重开走独立取消分支，清缓存、焦点与计时后重读当天。
- `miniprogram/pages/coach/picker-helpers.ts`、`helpers.ts`、`index.ts`、`index.wxml`、`index.wxss` 接入共享推断、30 项分页、封面与演示降级、保留多选的内嵌预览及单选替换。空日可沿用上次课或本馆模板，未手调组数时让服务端按历史预填。支持临场动作原位修改、属性、整组调序、相邻成组和解组、撤销、手动休息、大步进、练中和结课后另存模板。
- 结课面板支持全课 RPE 与教练备注。自动勾选仅用于已手填的组，并在本次提交副本上执行，忽略未完成临场动作前提示名称。同一桶内相同提交重试复用请求 ID。支持重开修改、放弃恢复和重新结课。正式计划自由命名替换先登记本馆动作，再换动作并重读当日。
- 排课复用整组移动与清理逻辑，平铺编辑同步逐组目标，增加 kg 半公斤步进、2–52 周校验、调期入口与范围钳位。绑定码按学员、绑定状态和有效期回显。`miniprogram/pages/profile/index.ts` 与教练档案统一限制体重 20–300 kg、最多一位小数。
- `tests/verify-v27-coach-sync.mjs`、`tests/verify-v22-mobile.mjs` 保留预约与历史核心断言，将旧速记方法测试迁到实际页面入口。新增双击结构锁、旧轮询、切人迟到响应、确认期间修改、组数优先级、预填与手填区分、媒体降级、结课丢响应重试、重开令牌和实例冲突、恢复与重新结课、模板、换动作、排课列和分组、跨学员草稿、绑定码及体重回归。

**实际验收**

- `npm.cmd run typecheck` 和 `npm.cmd run build` 退出 0，Web 与 MP 严格 TS 均通过。
- `npm.cmd run verify:all` 退出 0，19/19 套通过，含 V2.10 SQLite 和 PGlite。原生 `wcc.exe`、`wcsc.exe` 均为 `7 pages + 4 components, exit 0`。
- `node tests/verify-exercise-media.mjs <.tmp-verify-media-独立目录>` 退出 0，输出 `PASS media playback, seeking, byte ranges and original fallback`。按脚本要求将 TASK-021 的 215、247、303 三组样片和 WebP 封面复制至临时目录，结束后已清理。
- `git diff --check` 退出 0，只有工作区原有文件的 LF/CRLF 提示。

**后续验收与阶段 2B 注意事项**

- 阶段 2B 可直接复用阶段 1 返回结构。重开时计划 ID 和版本可能不变，按进度版本与重开令牌隔离。正式换动作可能仅返回版本，取消接口可能仅返回 `cancelled`，均需重读当天。避免将预填、自动体重、批量套用参考重量和加组克隆作为自动勾选依据。
- 本阶段验证覆盖模拟小程序页面调用真实隔离接口、微信原生编译和独立浏览器媒体播放。尚未在微信真机上检查软键盘高度、嵌套滚动手感、视频浮层与网络域名配置，留给视觉与交互验收。未使用外部生产 PG。

### 阶段 2B · Web 教练端临场速记持平与 Excel 遗留修补（2026-12-29，WorkBuddy `minimax-m4`）

沿用本单已过审方案与阶段 1 / 2A 接口。仅改动允许范围内的 Web 教练端文件与 `tests/verify-m2-coach-ui.mjs`，未触碰 `server/*`、`shared/*`、`miniprogram/*`、`data/studio.sqlite`，未执行 commit / push / 部署。

**改动清单**

- `web-coach/library.tsx`
  - 删除过时正则 `defaultLoadUnit`，改由 `shared/strength-calc.ts` 的 `inferLoadUnit` / `inferExerciseUnit` 提供 `libraryLoadUnit` / `libraryExerciseUnit`，修正力量器械与有氧器械误判并让 Web 排课也能推断 `次` / `秒`。
  - 置顶快捷动作改为按名称复用目录内封面（去重），封面改由 `MoveThumb` 立即渲染 `row.poster`，本地 `preview` 到达后自动升级为 `.webp`；`<img className="move-thumb">` 加 `referrerPolicy="no-referrer"`；加载失败回退为一致的占位卡片，不再 `hidden=true` 留空洞。
  - 新增 `allowFreeName`（自由命名 + 肌群标签入口）、`confirmLabel` 与 `LibraryExercise.free`，供临场速记直接多选或自由输入；完整保留 TASK-021 `Player` 视频 / GIF 播放与失败回退逻辑。
- `web-coach/components/prescription-editor.tsx`
  - 新增动作单位与负荷类型改用共享推断；`kg` 负荷输入限制最多 1 位小数并使用 `step="0.1"`（`lb` 保留 2 位、`%1RM` 不变），输入采用草稿态避免中间态被吞。
  - 新增 `structureLocked` 与 `onReplace`，由 `DayEditor` 决定换动作走草稿还是 `/api/replace-exercise`。
- `web-coach/components/day-editor.tsx`
  - 展开态按 `(sid, day)` 提升到父级（`isAdhoc` / 重开 / 练中自动默认展开），`WorkoutRecorder` 仍按 `plan.id`（含重开标识）重建内部 `logs`，保存 / 加记 / 结构变更后不再意外折叠。
  - `hasFloorOverlay` 或 `isAdhoc` 时摘要栏与现场操作统一读取 `state.plan.items`；`draft.rev < plan.rev` 不再显示「草稿未发布」，`draft.rev > plan.rev` 的真实新草稿仍保留提示；含覆盖层或重开态时隐藏发布行，避免 409 死锁。
  - 计划已开始 / 存在覆盖层 / 重开态时，「换动作」改为先冲刷未同步实绩、重读当天版本后调用 `POST /api/replace-exercise`（携带 `plan / rev / workoutRev / planInstanceId / reopenToken / index / name`），成功后统一重读当天。
  - 暴露 `shiftOpenerRef`，周历 `postpone` 改走统一的 `openShiftDialog`（修复残留旧预览态与焦点未恢复）。
- `web-coach/components/workout-recorder.tsx`
  - 空日：`<Library>` 多选 + 自由命名 + 肌群标签；新增「沿用上次课开练」与「套用本馆模板开练」（`POST /api/coach/floor/start-from`）；普通新增走 `adhoc/save` / `floor/append` 的 `prefill: true`（未手调组数交服务端权威预填），移除原漏填 RPE 且无二次确认的「确认记录并生效」。
  - 活跃记录区：所有写请求携带 `planInstanceId` 与重开 `reopenToken`；严格区分系统预填（`prefilled`）与用户手填（`userEdited`）；接入全部 `floor/mutate`（加组 / 删组 / 删动作 / 撤销本次速记 / 改名换动作 / 属性与备注 / 上下移 / 绑解超级组与复合组），全部串行先 `flush()` 再发结构操作；补齐加记表单缺失的 `负重方式 kg / lb / 自重` 选择器。
  - 修复额外加练组错误展示原处方目标的 Bug（改为「现场加练 · 无预设目标」）；为超级组 / 复合组增加连续左边框与组标题的成组视觉。
  - 结课区：可选全课 RPE 与教练课后备注（`scheduled` 仅发 `coachNote`，不覆盖学员日志），重开态预填 `workout.reopenDraft`；0 勾选且无手填组禁用结课，0 勾选但有手填组弹窗询问自动勾选，存在 0 完成临场动作时列名确认并以 `trimAdhoc: true` + 稳定 `clientRequestId` 提交。
  - 已结课态展示 `feedback.coachNote`，提供「重新打开修改」（`feedback/reopen`）与「另存为本馆模板」；练中态同样提供另存模板（`templates/create` `source: 'plan'` + 默认不勾的「保留本次重量作为参考」）；重开态展示醒目提示条与「放弃修改恢复原记录」（`feedback/reopen-cancel`），结课按钮改为「保存修改并重新结课」。
  - 代记 / 临场负重输入限制 `kg` 最多 1 位小数（`step="0.1"`），并提供 `−0.5` / `+0.5` 快捷微调；`lb` 保留 2 位小数。
- `web-coach/app.tsx`：学员体重改为 `min=20 / max=300 / step="0.1"`；馆长「按教练筛选」与默认选中、预警跳转统一包含 `substituteCoaches`；侧栏摘要条新增「协管：…」提示；周历 `postpone` 改调 `DayEditor` 的 `openShiftDialog`。
- `web-coach/components/controls.tsx`：`CodeButton` 在 `initialCode` 变为 `null` 时清空旧展示态，同时保护本页刚生成、尚未被陈旧刷新覆盖的新码。
- `web-coach/style.css` / `web-coach/workout.css`：新增封面占位卡片、自由命名框、临场动作卡片与成组视觉、重开提示条与教练备注样式。
- `tests/verify-m2-coach-ui.mjs`：保留全部既有断言，新增动作库封面立即展示与 `referrerPolicy="no-referrer"` 及失败占位回退、学员体重 `65.3 kg` 保存、`kg` 1 位小数与 `±0.5` 微调、`hasFloorOverlay` 下原位 `replace-exercise` 不再 409、空日 `start-from` 沿用上次课与服务端预填、加组 / 删组 / 改备注 / 改名 / 调序 / 绑超级组、练中与结课后另存本馆模板、结课 RPE 与教练备注、重开与放弃恢复、临场撤销、馆长按教练筛选包含协管学员。

**实际验收**

- `npm.cmd run typecheck` 退出 0（Web + MP strict TS）。
- `npm.cmd run build` 退出 0。
- `node tests/verify-m2-coach-ui.mjs`（经 `tests/support.mjs` 隔离临时目录启动服务后执行）→ `PASS m2-coach-ui`。
- `npm.cmd run verify:all` 退出 0，19/19 套 PASS（含 V2.10 SQLite 与 PGlite），`wcc.exe` / `wcsc.exe` 各 `7 pages + 4 components, exit 0`。
- `node tests/verify-exercise-media.mjs <.tmp-verify-media-临时目录>` 退出 0，输出 `PASS media playback, seeking, byte ranges and original fallback`；按脚本要求将 TASK-021 的 215、247、303 三组样片与 WebP 封面复制至独立临时目录，结束后已清理。
- `git diff --check` 退出 0，仅有工作区原有文件的 LF/CRLF 提示。

**遗留风险与后续验收**

- Web 端结构操作在桌面端为展开式布局，未照搬手机单手专注卡；`move_exercise` 仍受服务端「仅尾部临场区间」约束，混合课中对非尾部临场动作的移动会返回 409 并在界面提示。
- 超级组 / 复合组视觉分组仅在教练代记区实现，排课编辑器沿用原有分组样式。
- 自由命名入口仅在临场速记的 `<Library>` 开启（`allowFreeName`）；排课路径仍要求动作已登记于系统或本馆动作库，避免写入未登记动作。
- 结课保留一次最终确认弹窗（沿用原有「确认代为结课」交互），与忽略未完成临场动作的提示串联。
- 尚未在真实浏览器做桌面与 390px 窄屏的视觉验收，也未做真机 / 线上 PG 验证，留给阶段 4。



### 阶段 3 · 全量回归独立复验与跨模块缺陷审计（2026-12-29，WorkBuddy 国际版 DeepSeek `deepseek-v4.1-flash` + 协调者小修）

- **审计结论**：**通过**（0 P0、0 P1；发现 2 项 P2 观察）。
- **独立确定性验收**：`shared/types.ts` 与 `miniprogram/utils/types.ts`、`shared/strength-calc.ts` 与 `miniprogram/utils/strength-calc.ts` SHA256 逐字节一致；`data/studio.sqlite` 零变更、TASK-021/027 完整保留；`typecheck`、`build`、`verify:all`（19/19 + `wcc`/`wcsc` 7 页 4 组件）、`verify-exercise-media.mjs` 与 `git diff --check` 全部退出 0。
- **P2 收口**：协调者已就地修复 DeepSeek 发现的 P2-1（`web-coach/components/day-editor.tsx` 重开态遇更早更新的未发布草稿时，统一展示重开工作副本 `state.plan.items` 且不误显「草稿未发布」），并复跑全量 `typecheck` / `build` / `verify:all`。


### 阶段 4 · 视觉与交互验收（2026-12-29，Codex `gpt-6.1-terra` + 协调者补齐截图实测）

- **Web 教练端（1440×900 桌面 + 390×844 窄屏，浅色/深色双主题）**：
  - 动作库、空日、超级组、重开态、6 位绑定码、周历计划顺延/回退弹窗、自由命名条全部实现 `scrollWidth === innerWidth`（`1440/1440`、`390/390`，0 页面级横向溢出）。
  - 捕获 `console.error = 0`、`pageerror = 0`、`HTTP 4xx/5xx = 0`（排除预期的本地演示索引 404）；动作库首页 ReadyNex 远程封面 6/6 加载完成（`naturalWidth > 0`、`broken = 0`），无媒体动作渲染统一字首占位卡片，自由命名条与肌群输入排版清晰。
- **小程序教练端（375×812 与 375×520 软键盘矮视口合成布局检查）**：
  - 合成布局宽度 `375/375` 零溢出；重量步进输入宽约 99px，5 个控件全部位于视口内；选动作器底部提交按钮在 520px 矮视口下可见（`y ≈ 475–513`）。
- **未覆盖项（需真机/云端确认）**：微信真机软键盘高度、嵌套 `<scroll-view>` 触控手感、`<video>` 浮层播放及外部独立 PostgreSQL 集群多连接并发竞争尚未在真机/生产环境实测；本次未执行 `git commit`、`git push`、Render 部署或微信体验版上传。
