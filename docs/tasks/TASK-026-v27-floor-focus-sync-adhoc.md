# TASK-026 · Bodywork V2.7 教练端现场专注模式、零闪动后台同步与临场速记升级

- **状态**：已完成 ✅（方案经 Codex `gpt-6.3-astra` 审校定案，阶段 1 后端 + 阶段 2 小程序教练端 + 阶段 3 全量 17 套回归均已通过；待用户确认后上云与打包体验版）
- **前置审校记录**：[Codex gpt-6.3-astra 对抗性审核 V2.7 方案总览](t3-thread://v2/58b312fe-6d84-458c-bbaf-0466639f7b6b/thread:delegated-task:command%3Amcp%3A7d03d24c-319b-4d95-ab0b-cd53fed692b3%3Adelegate-task%3Av27-plan-review-codex-astra-20261227)（结论：**修订后通过**；共查出 5 项 P0、9 项 P1、6 项 P2 与 5 项架构追问，下文已全部吸收定案）
- **协同分工**：
  - **阶段 1（Codex `gpt-6.3-astra`）**：后端接口与数据不变量（`server/floor.mjs`、`server/server-core.mjs`、`server/training-metrics.mjs`、`server/analytics.mjs`、`server/synthesis.mjs`、`server/workout.mjs`、`server/strength.mjs`、`server/cycle-review.mjs`、`server/coach-tools.mjs`）、共享计算与类型同步（`shared/strength-calc.ts`、`shared/types.ts`、`miniprogram/utils/strength-calc.ts`、`miniprogram/utils/types.ts`）、双库一致性校验及新增后端回归套件 `tests/verify-v27-floor.mjs`。
  - **阶段 2（Antigravity）**：小程序教练端零闪动按日独立串行队列（`sync-store.ts`）、单动作/单组专注模式 + 目录总览、2–3 人半私教秒切、临场速记一等公民与统一智能选动作器、排课草稿独立自动保存队列、以及新增前端同步/专注回归套件 `tests/verify-v27-coach-sync.mjs`。
  - **阶段 3（全量验收）**：`npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all`（含微信原生 `wcc.exe` & `wcsc.exe` 编译校验）。

---

## 一、核心目标与显式非目标

### 目标
1. **消除勾选「完成」整屏闪动（0.x s ～ 数秒）**：彻底移除现场打卡/调重量/改次数时的全局 `busy` 锁定，改为 0ms 乐观更新 + 按 `(apiBaseUrl, coachUserId, gymId, studentId, day)` 独立权威队列的 350ms 防抖后台串行同步 + 极轻顶栏状态字 + 本机离线缓存兜底。
2. **恢复并升级「单动作 / 单组专注模式 + 一键切目录总览」**：复用并加固 `miniprogram/utils/workout-flow.ts`，解决训练计划退回长列表滚动的问题；支持超级组/复合组轮换、`±0.5` & `±2.5`（lb 为 `±5`）、kg 输入严限最多 1 位小数（修复 Excel `261218 #1`）、「套用到后续组」、自重隐藏负重行、组内倒计时、顶栏静默休息胶囊（不弹窗遮屏）、原位换动作。
3. **临场速记一等公民 + 完全不锁库统一选动作器**：适配「不提前发计划、计划在脑子里、训练时边练边记」的真实工作流——无预发计划首屏直出「临场速记」主入口；选动作支持 648+ 全库 + 本馆自定义 + 最近常用 + 按肌群筛选 + 一次多选 + 按器械/名称智能推断 `loadUnit`/`unit`，且**输入任意习惯叫法首行直接「使用『xxx』立即开始记录」**（可选 1 键部位标签，不选也能直接记）；加记后直达专注卡片续录；结课前支持任意动作现场 `+ 加一组`、删额外加练组、临场动作删组与删误加动作。
4. **2–3 人半私教并发秒切**：保留并强化「本节在练（最多 3 人）」顶栏快切，切出前静默冲刷对应学员队列，目标学员命中权威桶即 0ms 秒切并在后台静默校对版本。
5. **排课编排联动升级**：共用统一选动作器 + 独立防抖自动保存草稿队列（保留手动「发布计划」确认）。

### 显式非目标与红线
- **严禁触碰** `data/studio.sqlite`。
- **严禁触碰或覆盖**工作区暂缓中的 `TASK-021` 未提交文件及 `server/server-core.mjs` 中的 `openExerciseMedia`、`serveExerciseMedia`、`serveGif`、`exercises` 参数片段。
- 学员端本轮维持现有 `成果 / 我的` 双 Tab，不恢复学员端看计划。
- 严禁重新引入 AI/LLM、私信、trial、CSV 导入、雷达图或黑盒效率词。
- 本次任务不执行 `git push` 上云，也不自动打包/上传微信体验版。

---

## 二、Codex `gpt-6.3-astra` 评审意见逐条定案（5 P0 + 9 P1 + 5 追问）

1. **P0-1（处方与现场执行快照隔离）**：
   - 新增纯函数 `extractPrescriptionItems(items)` 剥离 `adHoc` 动作与 `plannedSets` 还原原处方组数；`draft/copy` 复制历史日时先处理处方（若整日全为 `adhoc` 动作则以有效实绩次数或默认 `10` 转为合法处方草稿，绝不将 `qty=0` 送进 `normalizePlanItems`）。
   - `replace-exercise` 检测到 `hasFloorOverlay(items)`（存在 `adHoc` 或 `plannedSets != null`）时，仅校验 `!(draft && draft.rev > plan.rev)`，禁止替换 `adHoc` 动作或已有加练组的动作（提示先移除加练组），然后走**专用原位快照替换**（只替换目标 `items[index]` 并重置该行 `setLogs[index]`，保留其余所有动作的 `id`/`adHoc`/`plannedSets`/`setTargets` 与实绩，插入新 `plans` 快照并迁移 `workout_progress`，不改旧草稿，不对混合快照调 `normalizePlanItems`）。
   - `publishDay` 若检测到当前 `plan` 已包含 `hasFloorOverlay(items)`，直接返回 `409 当前训练已包含现场加记或加练组，无法用草稿覆盖发布`。
   - `workout-flow.ts` 修复 `item.setTargets?.[set]?.warmup` 安全访问，加练组显示「现场加练 · 无预设目标」。
2. **P0-2（删除最后一个临场动作防快照复活）**：
   - 采纳最简稳妥方案：**严禁物理删除 `plans` 行**。
   - `floor/mutate` 的 `op: 'remove_exercise'`：当 `plan.kind === 'scheduled'` 时可删除任意 `adHoc` 动作；当 `plan.kind === 'adhoc'` 且 `items.length > 1` 时可删除任意临场动作；当 `plan.kind === 'adhoc'` 且 `items.length === 1`（最后 1 个动作）时返回 `409 至少保留 1 个临场动作，请先加记新动作后再删除，或清空当前实绩`。
3. **P0-3 & P0-4（按学员训练日独立权威状态 + 精确 HTTP 状态 + 禁跨计划覆盖）**：
   - `miniprogram/pages/coach/api.ts` 新增 `CoachApiError` 保留 `status`（`401/403/409/400/413`）。
   - 新增 `miniprogram/pages/coach/sync-store.ts`，每个 `(apiBaseUrl, coachUserId, gymId, studentId, day)` 维护唯一权威桶 `SessionBucket`；所有异步写入前冻结请求快照，回包无论 `editSeq` 是否前进均先更新 `bucket.workoutRev`，仅 `editSeq === req.editSeq` 才置 `已同步`；结构变更（`floor/append`、`floor/mutate`、`replace-exercise`）与 `finish` 必须串行排在同桶 `flushBucket` 之后且设置 `structuralPending`；409 严格区分 `same_plan` / `plan_changed` / `submitted`，**严禁跨 `plan.id` 覆盖**；`400/413` 报错不标记离线；`401/403` 停写并提示；固定名单缓存键加入 `coachUserId`。
4. **P0-5（草稿独立串行自动保存队列 + 稳定 ID 回填）**：
   - 排课草稿独立串行队列；严格校验全部条目合法才触发防抖保存（删空数量或非法数字直接跳过并提示，不静默转 `null`）；空列表不发保存请求；保存成功后按客户端临时键回填服务端 `items[i].id` 和 `draft.rev`，绝不覆盖正在输入的文本；清空、复制、导入、另存模板、发布全部串行等待在途保存，发布强校验 `draftEditSeq === draftAckSeq`。
5. **P1-1（处方完成率按原组位置计算）**：
   - `plannedSetsForItem(kind, item)` = `kind === 'adhoc' || item.adHoc ? 0 : (item.plannedSets ?? item.sets)`。
   - `completedTargetSetsForItem(kind, item, row)` = 仅统计 `row.slice(0, planned)` 中已完成组数（绝不用 `Math.min(done, planned)`，加练组不可顶替漏做的原处方组）。全量同步至 `training-metrics.mjs`、`analytics.mjs`（含周环和主观偏差）、`synthesis.mjs`、`server-core.mjs`（`sessionSummary`）、`cycle-review.mjs`、`coach-tools.mjs`。
6. **P1-2（加练组禁止回退处方次数造假 PR）**：
   - `sessionBests` 中若 `item.adHoc || (item.plannedSets != null && index >= item.plannedSets)`，缺少 `entry.reps` 时返回 `null`，禁止回退到 `item.qty`；真实记录的加练组正常计入容量、Epley、肌群、时长与 PR。
7. **P1-3（`startedExerciseRows` 消除误判）**：
   - `adHoc` 动作仅在存在真实痕迹（`done || rpe != null || weight != null || reps != null`）时算已开始；计划内动作原处方组按原基线判断，存在 `plannedSets != null`（有现场加练组）时 `hasStartedWorkout` 视为有现场进度保护，而 `replace-exercise` 直接明确拒绝含加练组的动作并提示先删加练组。
8. **P1-4（超级组与计时隔离）**：
   - 保留 `workout-flow.ts` 不等组数轮换（`A4+B3` 自动退短）；最后一组不启动休息；计时状态归属各自 `SessionBucket`，切人不串表。
9. **P1-5（临场速记空白未完成组）**：
   - 保持旧 `adhoc/save` 与 `floor/append` 默认兼容；新 UI 速记开录显式传入 `{ done: false, weight, unit, reps }` 的 `setLogs` 数组。
10. **P1-6（调期保持 `draft.rev` 与 `plan.rev` 原始先后关系）**：
    - `reschedule()` 按 `draft.rev < published` / `===` / `>` 三种关系分别分配 `next` 与 `next + 1`，不再把 `draft.rev < plan.rev` 错误翻转为 `draft.rev > plan.rev`。
11. **P1-7 / P1-8 / P1-9（轮询保护、双库/权限/体上限、独立教练轻量动作库）**：
    - 新增 `GET /api/coach/catalog`（映射 `/api/mp/coach/catalog`），独立从原始 `catalog.json` 投影 `{ name, muscles, equipment, category }`（不依赖 `TASK-021` 媒体索引）并单独计算 `coachCatalogVersion`，启用 gzip（匹配重写后路径 `/api/coach/catalog`），支持 `?version=` 命中时返回 `catalog: null` + 当前场馆最新 `customExercises`。
    - `POST /api/coach/floor/mutate`（映射 `/api/mp/coach/floor/mutate`）进入 `coachRecording` + `sharedCoachRoutes` + `postOnlyMobile`，强制校验 `plan/rev/workoutRev/exerciseIndex` 及可选 `exerciseId`；`floor/append` 与 `floor/mutate` 纳入大请求体上限（`MAX_PLAN_BODY_BYTES`）；`floorEntry` 新增可选 `muscles`（严格校验长度与非法字符）和 `loadUnit` 记录，并在 `floor/append` 返回中附带最新 `previousPerformances` 与 `latestE1rms`（消除 P2-5 空白上次表现）。

---

## 三、阶段 1 后端与共享契约细则（委派 Codex `gpt-6.3-astra`）

### 1. `shared/types.ts` & `miniprogram/utils/types.ts`（必须逐字节一致）
- `ExerciseItem` 增加可选 `plannedSets?: number;`（仅服务端现场加组时写入，表示原处方组数）。
- `AdHocEntry` 增加可选 `muscles?: string[];`。
- `FloorProgressResponse` 增加可选 `previousPerformances?: Record<string, PreviousPerformance>;` 与 `latestE1rms?: Record<string, number>;`。
- 新增：
  ```ts
  export interface CoachCatalogItem {
    name: string;
    muscles: string[];
    equipment: string[];
    category: string;
  }
  export interface CoachCatalogResponse {
    catalogVersion: string;
    catalog: CoachCatalogItem[] | null;
    customExercises: CustomExercise[];
  }
  export interface FloorMutationRequest {
    student: number;
    day: string;
    plan: number;
    rev: number;
    workoutRev: number;
    exerciseIndex: number;
    exerciseId?: string;
    op: 'add_set' | 'remove_set' | 'remove_exercise';
    setIndex?: number;
  }
  ```

### 2. `shared/strength-calc.ts` & `miniprogram/utils/strength-calc.ts`（必须逐字节一致）
- 修复 `startedExerciseRows(items, logs, options)`：
  - `item.adHoc` 动作仅检查 `entry.done || entry.rpe != null || entry.weight != null || entry.reps != null`。
  - 非 `adHoc` 动作仅将 `set < (item.plannedSets ?? item.sets)` 的原处方组与 `createInitialSetLogs` 基线比对；若 `set >= (item.plannedSets ?? item.sets)`（现场加练组），有 `entry.done || entry.rpe != null` 视为已开始。
  - 同时导出 `hasFloorOverlay(items: readonly ExerciseItem[]): boolean`（检查是否有 `item.adHoc || item.plannedSets != null`）。

### 3. `server/floor.mjs`
- `floorEntry(entry, append)`：
  - 支持可选 `muscles`（严格按 `cleanTagList` 同规格校验：数组或字符串，最多 10 项，每项 ≤24 字，不含 `\0`），供新建 `custom_exercises` 时写入 `muscles` JSON（`ON CONFLICT(gym_id, name) DO NOTHING`）。
  - `item` 上当 `loadUnit` 为 `'自重' | 'lb' | 'kg'` 时保留 `loadUnit`（不写 `load`，保持 `saved.plan.items[0].load === undefined` 兼容 `verify-v24-floor.mjs`）。
- `recordFloor(...)`：
  - `append` 时支持 `Array.isArray(body.entries) ? body.entries : [body.entry ?? body]`（完全兼容历史单 `entry` 与新多选 `entries[]`）。
  - 返回 `{ plan: next, workout, feedback: null, previousPerformances, latestE1rms }`（其中 `previousPerformances` 与 `latestE1rms` 通过 `trainingHistoryFor(db, student, day, items)` 补齐；`!append && body.confirm` 仍返回 `{ plan: next, setLogs }`）。
- 新增 `mutateFloor(db, student, day, body, plan, draft)`：
  - 校验 `plan` 存在、未提交反馈（调用方校验全历史版本均无反馈）；
  - **强制校验** `Number.isInteger(body.plan) && body.plan === plan.id`、`Number.isInteger(body.rev) && body.rev === plan.rev`、`Number.isInteger(body.workoutRev) && body.workoutRev === (current?.rev ?? 0)`（版本不符返回 `409`）；
  - 校验 `Number.isInteger(body.exerciseIndex)` 且 `items[body.exerciseIndex]` 存在；若传 `body.exerciseId`，校验 `items[body.exerciseIndex].id === body.exerciseId`（不符返回 `409`）；
  - 校验 `op` 为 `'add_set' | 'remove_set' | 'remove_exercise'`：
    - `add_set`：`target.sets < 30`（否则 400）；若 `!target.adHoc && target.plannedSets === undefined`，设置 `target.plannedSets = target.sets`；`target.sets += 1`；在 `setLogs[exerciseIndex]` 末尾追加一组预填上一组 `{ weight, unit, reps }` 且 `done: false` 的记录（若无上一组则默认 `{ done: false, weight: null, unit: target.loadUnit === 'lb' ? 'lb' : 'kg', reps: target.qty > 0 ? target.qty : null }`）。
    - `remove_set`：校验 `Number.isInteger(body.setIndex)` 且合法；若 `!target.adHoc`，必须 `target.plannedSets != null && body.setIndex >= target.plannedSets`（否则 `409 原始处方组不可删除`）；若 `target.adHoc`，必须 `target.sets > 1`（否则 `400 动作至少保留 1 组，如需移除请删除该动作`）；移除 `setLogs[exerciseIndex][body.setIndex]` 并 `target.sets -= 1`；若 `!target.adHoc && target.sets === target.plannedSets`，`delete target.plannedSets`。
    - `remove_exercise`：必须 `target.adHoc === true`（否则 `409 原始处方动作不可删除`）；若 `plan.kind === 'adhoc' && items.length <= 1`，返回 `409 至少保留 1 个临场动作，请先加记新动作后再删除，或清空当前实绩`；移除 `items[exerciseIndex]` 与 `setLogs[exerciseIndex]`。
  - 重新通过 `normalizeSetLogs(setLogs, items)` 校验维度一致；`rev = Math.max(plan.rev, draft?.rev ?? 0) + 1`，插入新 `plans` 快照，删除旧 `workout_progress` 并插入新 `workout_progress`（`rev: (current?.rev ?? 0) + 1, source: 'coach'`）；返回 `{ plan: next, workout, feedback: null, previousPerformances, latestE1rms }`。
- 导出 `extractPrescriptionItems(items, fallbackLogs)` 供 `draft/copy` 使用。

### 4. `server/training-metrics.mjs`、`server/analytics.mjs`、`server/synthesis.mjs`、`server/cycle-review.mjs`、`server/coach-tools.mjs`、`server/workout.mjs`、`server/server-core.mjs`
- 统一 `plannedSetsForItem`、`completedTargetSetsForItem` 与 `sessionBests` 防假 PR 修复。
- `server/workout.mjs`：
  - `hasStartedWorkout`：若 `hasFloorOverlay(items)` 为真，也返回 `true`（或结合原逻辑，保护含现场结构的计划不被普通调期/覆盖误动；同时撤销唯一误勾的普通计划保持原行为！）。
  - `publishDay`：若 `plan && hasFloorOverlay(decodeJson(plan.items))`，抛出 `409 当前训练已包含现场加记或加练组，无法用草稿覆盖发布`。
- `server/server-core.mjs`（**严禁触碰 TASK-021 媒体改动区域**）：
  - 在模块顶部独立投影轻量教练动作库 `coachCatalog = catalog.map(({ name, muscles, equipment, category }) => ({ name, muscles, equipment, category }))` 与 `coachCatalogVersion = sha256(JSON.stringify(coachCatalog))`。
  - 路由注册：`sharedCoachRoutes` 增加 `'floor/mutate'`；`mobileRoutes.set('catalog', 'coach/catalog')` + `readOnlyMobile.add('catalog')` + `routes.add('/api/coach/catalog')` + `postOnlyMobile` 自动或显式纳入 `floor/mutate`（注：`floor` 路由已有 `check(isPost, ..., 405)`）。
  - `MAX_PLAN_BODY_BYTES` 纳入 `floor/append` 与 `floor/mutate`。
  - `GET /api/coach/catalog` 返回 `{ catalogVersion: coachCatalogVersion, catalog: url.searchParams.get('version') === coachCatalogVersion ? null : coachCatalog, customExercises }`，并在响应层对 `/api/coach/catalog`（长度 > 4096）启用 gzip。
  - `POST /api/coach/floor/mutate` 进入 `floor` / `coachRecording` 分支，校验 `!completed` 后调用 `mutateFloor`。
  - `POST /api/replace-exercise` 支持 `hasFloorOverlay(items)` 专用原位快照替换分支（不改 `drafts`，拒绝替换 `adHoc` 或 `plannedSets != null` 动作，拒绝已开始动作，拒绝存在 `draft.rev > plan.rev` 的未处理草稿）。
  - `POST /api/draft/copy` 使用 `extractPrescriptionItems` 剥离现场字段并处理纯 `adhoc` 历史日复制。
  - `reschedule()` 保持 `draft.rev` 与 `plan.rev` 原始大小关系（`<` / `=` / `>`）。
  - `sessionSummary` 使用 `plannedSetsForItem(row.kind, item)`。

### 5. 后端专项回归 `tests/verify-v27-floor.mjs`（加入 `tests/verify-all.mjs`）
- 覆盖 SQLite（主服务）+ PGlite 内存 PostgreSQL 双库测试：
  - `floor/mutate` 的 `add_set` / `remove_set` / `remove_exercise`（含超级组 3+3 → 4+3、30 组上限、原处方组不可删、原处方动作不可删、最后一个临场动作 409 拦阻、缺失/过期 `plan`/`rev`/`workoutRev`/`exerciseId` 409、已结课 409、跨馆与未授权教练 403、同馆代课放行）。
  - 计划内加组后的 `replace-exercise`（允许替换另一个未开始动作、拒绝替换含加练组动作、拒绝存在更新草稿时替换）、`publish` 409 保护、`draft/copy` 剥离现场字段与纯临场日复制、`reschedule` 保持 `draft.rev < plan.rev` 关系。
  - 统计与 PR 口径：原处方 3 组加练第 4 组后，完成 `(✓,✓,✗,✓)` 时 `completedTargets=2 / plannedSets=3 (67%)`、完成 `(✗,✗,✗,✓)` 时 `0%`、空实绩加练组不造假 PR、有效加练组计入容量与真实 PR。
  - `floor/append` 多动作批量追加 + `muscles` 写入 `custom_exercises` + 返回 `previousPerformances`。
  - `GET /api/coach/catalog` 与 `GET /api/mp/coach/catalog` 版本缓存、gzip、跨馆自定义动作隔离、学员 token 401/403 拒绝。

---

## 四、阶段 2 小程序教练端改造细则（Antigravity）

1. **新增模块**：
   - `miniprogram/pages/coach/api.ts`：新增 `CoachApiError`（保留 `status`），固定名单 Key 含 `coachUserId`。
   - `miniprogram/pages/coach/sync-store.ts`：按 `(baseUrl, coachUserId, gymId, studentId, day)` 管理唯一权威 `SessionBucket`、350ms 防抖串行队列、本机离线缓存、409 分类冲突处理、2–3 人秒切缓存、隔离计时器状态。
   - `miniprogram/pages/coach/picker-helpers.ts`：统一动作选择器检索、大肌群筛选（复用到 `muscle-groups.ts`）、按器械/名称智能推断 `loadUnit`/`unit`、多选与自由命名辅助。
2. **升级 `miniprogram/utils/workout-flow.ts`**：
   - 修复 `item.setTargets?.[set]?.warmup`；加练组提示「现场加练 · 无预设目标」；临场动作提示「临场记录 · 无预设目标」；兼容结构变更后的焦点边界与安全差异对比。
3. **升级 `miniprogram/pages/coach/{index.ts,index.wxml,index.wxss,helpers.ts}`**：
   - 现场执行默认专注模式 + 一键切目录总览 + 顶栏极轻同步状态字 + 静默顶栏休息胶囊 + 组内秒表 + `±0.5`/`±2.5`（lb `±5`）+ kg 严限最多 1 位小数（保留 `20.` 中间态）+ 套用到后续组 + 自重藏负重行 + 专注卡片内 `+ 加一组` / 删多余组 / 临场删动作 / 原位换动作。
   - 无计划首屏直出「临场速记」主卡片；临场速记与排课编排共用统一智能动作选择器（不锁库自由命名 + 可选部位标签 + 多选 + 648+ 全库）。
   - 排课草稿独立串行自动保存队列（严格校验 + 回填稳定 `id` + 保留手动「发布计划」）。
   - 完整保持 `verify-v22-mobile.mjs` 既有方法与断言契约，并新增 `tests/verify-v27-coach-sync.mjs`（加入 `tests/verify-all.mjs`）。

---

## 五、交接记录

（待阶段 1、阶段 2、阶段 3 完成后逐段追加）

### 阶段 1（Codex）交接记录

2026-12-27 已完成后端、共享契约与双库专项回归，阶段 2 可接入。

- `shared/types.ts`、`shared/strength-calc.ts` 与小程序同名副本已同步。新增现场结构标记、教练目录及变更类型，`FloorAppendRequest` 支持单项或批量。开始状态区分原处方、预填加练和临场实绩。
- `server/floor.mjs`、`server/strength.mjs`、`server/workout.mjs` 与 `server/server-core.mjs` 已接入教练轻量目录、版本缓存、gzip、批量加记、肌群校验、加删组与删除临场动作。写入复用授权学员的事务，保留历史快照，按新版本迁移进度。含现场结构的计划禁止覆盖发布。调期保留草稿与计划的版本先后关系。
- 原位换动作只重置目标行，保留其他实绩及旧草稿。移除最后一项现场结构后，若草稿仍比计划旧，继续使用原位替换分支。较新草稿仍返回 409。复制纯临场日时，每个动作取首个已完成且有效的次数或秒数，缺失时用 10。混合日仅复制原处方，恢复原组数并保留逐组目标。
- `training-metrics.mjs`、`analytics.mjs`、`synthesis.mjs`、`cycle-review.mjs`、`coach-tools.mjs` 及单课小结统一按原处方位置统计。实际完成组、负重容量、时长及有效 PR 包含加练。缺次数的加练不套用处方次数。
- 新增 `tests/verify-v27-floor.mjs` 并注册到 `tests/verify-all.mjs`。开发依赖加入 `@electric-sql/pglite`，通过 `server/db-postgres.mjs` 导出的既有查询绑定和初始化 SQL 运行内存 PostgreSQL。未改表结构或 SQLite 适配器。Dockerfile 与启动器补充运行文件检查，`X-Bodywork-API` 保持 2.5。

**验收结果**（Windows PowerShell 5.1，Node.js 24.20.0）

- `npm.cmd run typecheck`、`npm.cmd run build`、`node tests/verify-v27-floor.mjs` 均退出 0。SQLite 与 PGlite 使用同一套 HTTP 断言，覆盖权限、代课、请求体上限、缓存、并发冲突、历史复制、调期、统计与 PR。3 组处方加 1 组后，完成第 1、2、4 组的周环为 67%，仅完成第 4 组为 0%。
- `npm.cmd run verify:all` 全部 16/16 通过，含原有 V2.2、V2.4、V2.5、M1 与新增 V2.7。微信 wcc.exe、wcsc.exe 均退出 0，覆盖 7 页与 4 组件。
- 两对共享文件经逐字节比较一致，`git diff --check` 通过。全程使用独立 `.tmp-verify-*` 与合成数据，未访问活库。TASK-021 暂缓文件未改动，单独复核 `server-core.mjs` 原媒体差异对应的 Git 文件哈希仍为 `03b4a03`。未改教练页面，未提交或推送。

**阶段 2 注意事项**：`floor/mutate` 必传当前 `plan`、`rev`、`workoutRev`、`exerciseIndex`，建议同时传 `exerciseId`。加记和变更回包可直接更新计划、进度及上次表现。换动作维持返回 `{ rev }`，应重读当日快照后再续写。加练组可能超出 `setTargets` 长度，展示需使用可选访问。PGlite 覆盖 PostgreSQL 语法和事务路径，未连接独立 PostgreSQL 集群验证多连接锁竞争。

### 阶段 2 & 阶段 3（Antigravity）交接记录

2026-12-27 完成小程序教练端零闪动同步引擎、默认专注模式 + 目录总览、临场速记一等公民与不锁库智能动作选择器、2–3 人半私教秒切与排课草稿独立自动保存，并通过全量 17 套回归验收。

#### 修改清单
1. **专注引擎加固（[miniprogram/utils/workout-flow.ts](../../miniprogram/utils/workout-flow.ts)）**：
   - 修复 `item.setTargets?.[set]?.warmup` 安全访问（消除超级组加练超出 `setTargets` 时的目录异常）；
   - 新增 `isExtraSet` 与 `clampPosition`；加练组展示「现场加练 · 无预设目标」、临场动作展示「临场记录 · 无预设目标」；加固 `differences()` 防止维度不匹配越界。
2. **教练请求错误分型与缓存（[miniprogram/pages/coach/api.ts](../../miniprogram/pages/coach/api.ts)）**：
   - 新增保留 `status` 与 `network` 标记的 `CoachApiError`，精确区分 `401 / 403 / 409 / 400 / 413` 与网络离线；
   - 固定名单 `本节在练` 缓存键加入 `coachUserId`（向后兼容读取旧键）；新增按 `(baseUrl, coachUserId, gymId, studentId, day)` 隔离的离线备份存储与按 `(baseUrl, gymId)` 隔离的教练轻量动作库版本缓存 `fetchCoachCatalog`。
3. **零闪动独立串行同步引擎（[miniprogram/pages/coach/sync-store.ts](../../miniprogram/pages/coach/sync-store.ts)）**：
   - 建立按 `(baseUrl, coachUserId, gymId, studentId, day)` 唯一权威桶 `SessionBucket`，取消勾选「完成」/调重/改次时的全局 `busy` 锁定，改为 0ms 乐观更新 + 350ms 防抖串行队列；
   - 冻结请求快照，任何成功回包均先推进确认 `workoutRev`，绝不让延迟旧响应覆盖新输入；结构变更（`floor/append`、`floor/mutate`、`replace-exercise`）与 `finish` 串行排在同桶冲刷之后；
   - 409 严格分类 `same_plan` / `plan_changed` / `submitted`，禁止跨 `plan.id` 覆盖；400/413 标为同步异常而非离线；计时器按学员隔离绑定在桶内，半私教切人不串表。
4. **统一不锁库智能选动作器（[miniprogram/pages/coach/picker-helpers.ts](../../miniprogram/pages/coach/picker-helpers.ts)）**：
   - 合并 648+ 内置动作库 + 本馆自定义动作 + 最近常练动作，支持关键词/肌群筛选、一次多选、按器械与名称自动推断 `loadUnit`（`kg`/`自重`）与 `unit`（`次`/`秒`），以及完全不锁库的自由命名（输入任意个人叫法首行直接「使用『xxx』加入」，可选 1 键部位标签）。
5. **教练工作台与排课自动保存（[miniprogram/pages/coach/index.ts](../../miniprogram/pages/coach/index.ts)、[index.wxml](../../miniprogram/pages/coach/index.wxml)、[index.wxss](../../miniprogram/pages/coach/index.wxss)、[helpers.ts](../../miniprogram/pages/coach/helpers.ts)）**：
   - 现场执行默认进入单动作/单组专注模式，顶部提供「专注模式 / 目录总览」一键切换、横向动作与组次胶囊条、静默顶栏休息胶囊（不弹窗遮屏）、组内秒表、`±0.5` & `±2.5`（lb `±5`）、kg 输入严限最多 1 位小数（保留 `20.` 中间态）、`kg ⇄ lb` 真实换算、「套用到后续组」、自重自动隐藏负重行（修复服务端省略 `loadUnit` 时的自重识别）、卡片内 `+ 加组` / `删此组` / `删动作` / `清空实绩` / 原位 `换动作`；
   - 无预发计划首屏直出「临场速记 · 边练边记」主入口与最近常练快捷胶囊，选动作即创建空白未完成组并直达专注卡片；
   - 2–3 人半私教「本节在练」顶栏切档命中内存桶实现 0ms 秒切与后台静默校验；
   - 排课编排页共用统一动作选择器并接入独立 600ms 严格校验自动保存队列（回填稳定服务端 `id`，保留正在编辑文本，删空数量不发非法草稿，发布强校验已确认版本）。
6. **新增前端专项回归（[tests/verify-v27-coach-sync.mjs](../../tests/verify-v27-coach-sync.mjs) & [tests/verify-all.mjs](../../tests/verify-all.mjs)）**：
   - 覆盖零闪动 `toggle`/`step`/`input`、kg 1 位小数拦截、超级组 3+3→4+3 轮换与静默休息、A→B→A 延迟回包并发竞态、`floorAddSet`/`floorRemoveSet` 串行冲刷、400 错判防护、离线暂存与重连恢复、409 `same_plan` 与 `plan_changed` 禁跨计划覆盖、无计划自由命名「宽拉自创」+ 部位标签「背」多选开录、以及排课草稿自动保存与稳定 `id` 回填。

#### 验证输出（2026-12-27）
- `npm.cmd run typecheck`（Web + 小程序 strict TS）：Exit 0
- `npm.cmd run build`：`web-coach/dist/app.js` 1.4mb，Exit 0
- `npm.cmd run verify:all`：**17 / 17 套件全部通过**（含 SQLite + PGlite 双库 `verify-v27-floor`、`verify-v27-coach-sync`、Playwright Web E2E `m2-coach-ui`、以及微信原生 `wcc.exe 7 pages + 4 components, exit 0` 与 `wcsc.exe 7 pages + 4 components, exit 0`）
- `git diff --check`：0 报错；`data/studio.sqlite` 与暂缓中的 `TASK-021` 媒体文件原样保留未改动。

#### 遗留事项与下一步
- 尚未执行 `git commit` / `git push` 上云，尚未打包体验版（`releases/miniprogram/v2.2.10`）；待用户在真机/本地审阅确认后，再使用隔离发布流程上线 Render 与打包小程序。
- 独立 PostgreSQL 集群下的多连接并发锁竞争仅通过 PGlite 内存 PostgreSQL 验证，上线 Render 后可在云端实测验证一次。

## 交接记录 · 2026-12-27 教练工作台界面改版

### 交互与范围

- **小程序带课**。从名单进入学员后，收起场馆大标题和全局导航。顶部保留返回名单、姓名、日期、未成年和代课标识、同步与三人快切。按姓名或编号本地筛选，重名及长姓名附编号。筛选不会改写本节固定名单。
- **现场记录**。未排课时先显示临场速记和最近常练。已有计划时先显示本节已完成组数、动作导航、当前组和目标。横向动作和组次条跟随当前项，加组独立可见。重量与次数两行的数值居中对齐，大步与小步调重同排。保留自重、计时、超级组轮换与撤销。把删除、清空、结束训练、专项测试和调期移出高频录入区。同步异常展示具体原因，进度条包含加练，沿用原有统计口径。
- **动作选择器**。现场与排课继续共用选择器。打开时定位到顶部，隐藏下层操作区。区分选用自由名称与确认提交，按需调整初始组数、负重和单位。
- **网页教练端**。侧栏可按姓名和编号搜索及切换，保留授权名单中的完整下拉选项。预警或纪录跳转前核验学员 ID，清除搜索和教练筛选，再定位训练日。总览保留四项指标，提醒与 PR 按条或项计数。宽屏并排展示预警和近期纪录，窄屏按需展开账号、搜索与档案工具，周历一行显示七天。
- **专注带课**。网页通过独立的 `hidden` 容器收起今日总览，保留当前学员、日期、日计划编辑器及已有组件键。GSAP 仅驱动今日进度条和明细展开，随组件卸载回收，响应减少动态效果。原图表继续使用已有动画。小程序使用原生 WXSS，沿用双端本地系统字体。
- **文件范围**。`miniprogram/pages/coach/index.{ts,wxml,wxss}`、`web-coach/{app,roster,calendar}.tsx`、`web-coach/components/coach-overview.tsx`、`web-coach/style.css`、`package.json` 与锁文件、`tests/verify-m2-coach-ui.mjs`、`tests/verify-v27-coach-sync.mjs`。未变更学员端、接口、统计、数据库和同步队列。保留之前的 PGlite 依赖及 TASK-021 工作。

### 审校与验证

两轮方案均由指定的 Codex gpt-6.3-astra 高推理审校。第一轮按界面改造范围隔离同步问题，保留输入节点、事件、冲突规则、组件生命周期与权限。第二轮落实搜索范围、重名识别、折叠后焦点保持、窄屏弹窗、减少遮挡和选择器定位。

- `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0。17 套回归通过，覆盖隔离 SQLite、PGlite、权限及训练不变量、Web Playwright 和小程序同步。微信 `wcc.exe` 与 `wcsc.exe` 均编译 7 页、4 组件，退出 0。所改文件 `git diff --check` 通过。
- 新增搜索无结果保持选中、清除筛选后跨学员跳转、收放总览保留日期节点、键盘焦点、减少动态效果、移动端账号与工具开合、七天周历同排及小程序筛选不改变固定名单等断言。
- 在隔离合成数据下检查 Web 320、360、390、768、800、1024、1141、1440 像素宽度，无页面级横向溢出。另对小程序合成页面状态做了 WXML 与 WXSS 转换后的辅助布局检查，覆盖三人重名、长名称、休息、目录、自重、加记、选择器、离线和计划冲突。该检查不能替代微信客户端渲染。

### 后续验证与已知风险

- 真机重点检查键盘升降、连续调重、动作及组次条自动定位、三人快切和长列表选择器。新增 GSAP 后本地 Web 压缩构建显示约 1.5 MB，尚无生产弱网测量。
- 审校发现既有流程可能在未保存的排课草稿切人、加记或切馆后的延迟回包、连续结构操作、较早轮询响应覆盖新状态时发生竞态。本轮未改动这些异步写入逻辑，需单独补守卫与竞态回归。
- 仅本地完成，未触碰 `data/studio.sqlite`，未提交、推送、部署或上传微信体验版。
