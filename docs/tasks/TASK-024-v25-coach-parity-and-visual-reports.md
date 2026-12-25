# TASK-024：Bodywork V2.5 — 馆长团队解耦、去文本可视化推演报告与小程序教练端全功能持平

- **状态**：已完成 ✅（Stage 1 后端 + Stage 2 Web 重构 + Stage 3 小程序持平与去计划查看均已通过全量回归）
- **版本目标**：V2.5（`X-Bodywork-API: 2.5`）
- **协同分工**：
  - **Antigravity**：需求梳理、V2.5 契约与任务单设计、Stage 2 Web 教练端去冗余与可视化 PDF/PNG 报告、Stage 3 小程序教练端全功能持平与学员端隐藏计划查看、全量验证与实测验收。
  - **Codex**：Stage 1 核心后端（确定性体能推演引擎 `server/synthesis.mjs`、馆长教职创建加固、小程序教练端全量路由持平与权限边界、共享类型同步、双库兼容、新增回归套件 `tests/verify-v25-synthesis-parity.mjs`）。
- **硬红线**：
  - 严禁引入任何 AI / LLM / DeepSeek / 私信 / 免登录 trial 逻辑；所有体能状态「推演」必须 100% 基于运动科学与规则计算，确定性可复现。
  - 严禁触碰当前工作区未提交的 `TASK-021` 动作库媒体暂缓改动（`server/exercise-media.mjs`、`server/server-core.mjs` 中的 `exercise-media` 片段、`miniprogram/pages/exercise-detail/*`、`web-coach/library.tsx`、`tools/`、`tests/verify-exercise-media.mjs` 等）。
  - 严禁修改或污染活库 `data/studio.sqlite`；双库（SQLite + PostgreSQL）完全一致，`Dockerfile` 与 `launcher/launch.mjs` 同步更新。

---

## 1. 产品重构需求（来自真实体能训练馆双人实测反馈）

### 网页端（Web Coach）
1. **移除手动「别名管理」入口**：顶部导航不再暴露手动输入别名的独立入口（后端既有别名表与兼容逻辑可保留以不破坏数据库结构与旧测试）。
2. **明确区分「馆长管理」与「教练带教」，修复并强化馆长新建教练账号体验**：
   - 修复 `server/gyms.mjs` 中 `createStaff` 对可选 `phone` 空格/空串处理与错误提示，确保馆长在 Web 和小程序均可稳定新建教练/馆长账号。
   - 网页端为 `gym_admin` / `superadmin` 提供醒目的「教练管理 / 场馆管理」入口；打开后将「新建教练账号」与「教练团队列表（含角色、带教学员数、启停、改密）」置于首屏顶部，状态/错误提示紧邻提交按钮，不再埋在场馆品牌下方。
3. **移除「体征与伤病档案」与评估冗余**：
   - 从侧边栏、学员卡片、今日总览明细中移除 `体征与伤病档案`、`ProfileSummaryBadge`、`状态监控`（`CoachReadiness`）与 `伤病标签` 列。
   - 保留极简的「未成年学员（报告默认发家长）」与可选「体重 (kg)」于 `管理学员档案` 内，数据库 `students.profile` 字段与 `/api/coach/profile` 保持兼容不破坏。
4. **整合「周期报告 / 个人训练报告 / 阶段训练摘要」为「可视化训练报告与推演中心」**：
   - 彻底告别纯文本长段和「每个动作画一张折线图」的清单堆砌。
   - 面向体能训练馆，基于现有训练记录、组数、容量、RPE、6 大肌群分布、出勤节律与同条件专项测评进行**确定性体能推演（零 AI）**，以多维图表呈现，并支持一键导出**高清可视化 PDF 报告**与**高清 PNG 长图**（支持自定义日期区间或关联已建训练周期并一键保存/发送）。
5. **重塑「表现趋势」**：
   - 删除「客观摘要」纯文本区块，大幅减少文字叙述。
   - 引入「5 维体能自比雷达图（本期 vs 上期）」、「负荷 × RPE 效率走势」、「肌群结构均衡对比（含推/拉比、上/下肢比、核心占比）」与「动作表现与里程碑」，明确呈现非力量维度的进步（出勤稳定、同等强度更轻松/抗疲劳增强、肌群更均衡、专项测试提升），不预设每次力量必须增长。
6. **删除「晨起恢复、伤痛与体能测评」卡片**：从 `表现趋势` 中完整移除截图对应的该模块。

### 小程序端（WeChat Miniprogram）
1. **以教练端为核心，功能尽可能与网页端持平且便捷化**：
   - 已登录教练账号时自动直达教练工作台（保留扫码绑定直达学员登录）。
   - 移动端教练工作台支持完整闭环：`总览`（今日进度/闭环率/断练预警/高 RPE 预警/里程碑）、`带课与排课`（1–3 人现场快切执行、临场直记/加记、专项测试、周历查看、完整日计划草稿编排/发布/复制历史/套用模板/存模板/顺延回退、多周周期快捷查看与发布、Canvas 2D 多维趋势图与高清报告图导出分享）、`动作与模板`（自定义动作库增删、模板列表、批量分发团课）、`管理`（馆长新建/启停/改密教练账号、重分配学员、发入馆码、场馆设置；教练新建/编辑/归档恢复学员、代课分配、发绑定码/解绑）。
   - 修复 `miniprogram/pages/coach/index.ts` 中返回/切页/退出被 `busy` 卡住的问题。
2. **学员端暂不优化，仅删除「能直接看训练计划」的功能**：
   - 保留学员端页面结构、账号绑定、`成果`（图表统计）与 `我的`（不含已发布训练周列表），以及后端 `/api/mp/*` 学员接口，供下一阶段扩展。
   - 移除 `pages/today` 中展示训练计划、动作目录与逐组跟练的界面，改为简洁提示并引导前往「成果」或「教练工作台」；移除 `pages/profile` 中的「已发布训练周」计划入口。

---

## 2. Stage 1 后端契约设计（交由 Codex 实现）

### 2.1 `server/synthesis.mjs` — 确定性体能状态推演与综合报告引擎（ZERO AI）
新增 `computeTrainingSynthesis(db, studentRow, { startDay, endDay, cycleId, gymBrand })` 与供 `computeStudentAnalytics` 复用的轻量推演计算：
- **路由**：
  - `GET /api/coach/student/synthesis?student=<id>&start=<YYYY-MM-DD>&end=<YYYY-MM-DD>[&cycle=<id>]`
  - `GET /api/mp/coach/synthesis?student=<id>&start=<YYYY-MM-DD>&end=<YYYY-MM-DD>[&cycle=<id>]`
- **日期校验**：校验 `start <= end`，最大跨度 ≤ 366 天；自动计算等长对比上期 `[priorStartDay, priorEndDay]`。
- **返回结构（`TrainingSynthesisResponse`，同步写入 `shared/types.ts` 与 `miniprogram/utils/types.ts`）**：
  - `student: { id, name, weeklyGoal, isMinor, defaultRecipient }`
  - `gymBrand: { name, logoUrl, slogan }`
  - `startDay`, `endDay`, `priorStartDay`, `priorEndDay`
  - `overview`:
    - `sessionsPlanned`, `sessionsCompleted`, `priorSessionsCompleted`
    - `adherencePct`（完成课次 / 区间目标课次，上限 100）
    - `completedSets`, `plannedSets`, `setCompletionPct`
    - `totalVolumeKg`, `priorVolumeKg`, `volumeDeltaPct`
    - `avgRpe`, `priorAvgRpe`, `rpeDelta`
    - `efficiencyIndex`（有效组数与标准化容量在单位 RPE 下的产出效率，本期值）, `priorEfficiencyIndex`, `efficiencyDeltaPct`
    - `streakWeeks`, `activeDays`
  - `radar`: 固定 5 维（每项 `{ key, label, current: number, prior: number, detail: string }`，范围 `0–100`）：
    1. `consistency`（出勤节律）
    2. `workCapacity`（有效负荷）
    3. `loadEfficiency`（负荷效率：同等 RPE 下产出更高或同等负荷 RPE 下降即涨分）
    4. `structuralBalance`（肌群均衡：6 大肌群覆盖与推拉/上下肢均衡度）
    5. `performance`（专项与表现：兼容力量、自重次数、计时耐力与同条件专项测评）
  - `loadSeries`: 按场次（≤ 16 场）或按周（> 16 场自动聚合）输出的负荷与适应序列：
    - `Array<{ label: string; day: string; sessions: number; sets: number; volumeKg: number; rpe: number | null; efficiency: number | null }>`
  - `muscleBalance`:
    - `groups`: 6 大肌群（`腿部`、`背部`、`胸部`、`肩部`、`手臂`、`核心`）本期 vs 上期 `{ group, sets, prevSets, sharePct, prevSharePct, volumeKg, prevVolumeKg, durationSec, prevDurationSec, exercises }`
    - `ratios`: `{ pushSets, pullSets, pushPullRatio: number | null, pushPullStatus: '均衡' | '推偏多' | '拉偏多' | '待补充', upperSets, lowerSets, upperLowerRatio: number | null, upperLowerStatus: '均衡' | '上肢偏多' | '下肢偏多' | '待补充', coreSharePct: number }`
  - `weeklyRhythm`: `Array<{ weekStart: string; completedSessions: number; weeklyGoal: number; completedSets: number; plannedSets: number; avgRpe: number | null; volumeKg: number }>`
  - `assessments`: 按 `(metric, unit, condition)` 聚合（自动经别名规范化），每项 `{ metric, unit, condition, count, firstDay, firstScore, latestDay, latestScore, delta, deltaPct, points: Array<{ day, score, note }> }`
  - `milestones`: 区间内代表性动作最佳与测评突破（最多 8 条）
  - `deduction`（纯规则运动科学推演，零 AI）：
    - `phase`: `'efficient_adaptation' | 'progressive_overload' | 'fatigue_accumulation' | 'steady_maintenance' | 'rebuilding'`
    - `phaseLabel`: `'高效适应期' | '良性超负荷期' | '疲劳累积信号' | '稳态巩固期' | '节律重启期'`
    - `phaseTone`: `'good' | 'info' | 'warn' | 'neutral'`
    - `headline`: 简明一句话综合结论（≤ 40 字）
    - `evidenceTags`: 2–4 个短数据标签
    - `cards`: 3 张结构化推演卡片 `{ kind: 'adaptation' | 'balance' | 'next_phase', title: string, summary: string, action: string }`
    - `nonStrengthWins`: string[]（非力量维度进步亮点徽章）
  - `cycle`: 可选，当传入 `cycle` 且属于该学员时附带 `{ id, goal, start, weeks, note, version, sent }`（支持统一报告中心直接发送周期报告）。
- **同步增强 `computeStudentAnalytics` (`AnalyticsResponse`)**：
  - 保留既有全部字段不变（确保 `verify-m1-analytics-pr.mjs` 等完全向后兼容）。
  - 新增 `radar`、`loadSeries`、`muscleRatios`、`deduction` 字段，供 Web `表现趋势` 与小程序 `趋势` 直接渲染多维图表，无需重复请求。

### 2.2 馆长账号创建加固（`server/gyms.mjs`）
- `createStaff`：
  - 将可选 `phone` 改为 `const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : ''; const phone = rawPhone || null;`（避免空格触发“请填写必填字段”误报）。
  - 显式处理 `phone === null` 时的冲突查询（仅当 `phone != null` 时匹配 `phone`，避免 SQL `IN (?, NULL)` 语义隐患）：
    - `phone ? 'SELECT id FROM users WHERE username IN (?, ?) OR phone IN (?, ?)' : 'SELECT id FROM users WHERE username = ? OR phone = ?'`
- `handleGymRoute`：
  - 保持严格的 `session.channel === 'web_coach'` 与 `gym_admin` / `isSuperadmin` 权限校验；当请求来自移动端教练（`mobileToken`）时，`isSuperadmin` 恒为 `false`，但本馆 `gym_admin` 可正常管理本馆设置、教练团队与学员归属，普通 `coach` 访问教职管理路由返回 `403`。

### 2.3 小程序教练端 Web 持平路由（`server/server-core.mjs`）
- 升级 `GET /api/mp/coach/me` 返回值（向后兼容保留 `activeGym`, `memberships`, `moves`, `students`）：
  - 新增 `user`、`gymRole`、`customExercises`、`coaches`（本馆在职教职列表，用于筛选/代课）、`archivedStudents`（已归档学员摘要列表）。
  - `students` 每项保留既有字段，新增 `weeklyGoal`、`coachUserId`、`coachName`、`profileRev`、`isMinor`、`substituteCoaches`。
- 在 `mobileRoutes` 中映射以下全部 Web 教练能力（全部复用现有路由与多租户鉴权逻辑）：
  - 总览与趋势报告：`overview` -> `coach/overview`、`analytics` -> `coach/student/analytics`、`synthesis` -> `coach/student/synthesis`
  - 学员管理：`students` -> `students`、`student/update` -> `coach/student/update`、`student/archive` -> `coach/student/archive`、`student/unbind` -> `coach/student/unbind`、`student/coaches` -> `coach/student/coaches`、`profile` -> `coach/profile`、`gym-join-code` -> `coach/gym-join-code`、`gym-coaches` -> `coach/gym-coaches`
  - 排课与周历：`calendar` -> `calendar`、`draft` -> `draft`、`draft/delete` -> `draft/delete`、`draft/copy` -> `draft/copy`、`draft/import-template` -> `draft/import-template`、`publish` -> `publish`
  - 动作库、模板与批量分发：`exercises` -> `coach/exercises`、`exercises/delete` -> `coach/exercises/delete`、`resources` -> `coach/resources`、`templates/create` -> `coach/templates/create`、`templates/update` -> `coach/templates/update`、`templates/delete` -> `coach/templates/delete`、`teams/create` -> `coach/teams/create`、`teams/update` -> `coach/teams/update`、`teams/delete` -> `coach/teams/delete`、`distribute` -> `coach/distribute`
  - 多周训练周期：`cycle/list` -> `coach/cycle/list`、`cycle/create` -> `coach/cycle/create`、`cycle/load` -> `coach/cycle/load`、`cycle/save` -> `coach/cycle/save`、`cycle/publish` -> `coach/cycle/publish`、`cycle/preview-report` -> `coach/cycle/preview-report`、`cycle/send-report` -> `coach/cycle/send-report`、`cycle/confirm-review` -> `coach/cycle/confirm-review`
  - 馆长场馆与团队管理（仅 `gym_admin` 可用，普通教练返回 403）：`gym/settings` -> `gym/settings`、`gym/staff` -> `gym/staff`、`gym/staff/create` -> `gym/staff/create`、`gym/staff/attach` -> `gym/staff/attach`、`gym/staff/status` -> `gym/staff/status`、`gym/staff/reset-password` -> `gym/staff/reset-password`、`gym/students/reassign` -> `gym/students/reassign`
- 同步更新 `X-Bodywork-API` 为 `'2.5'`（`server/server-core.mjs`、`launcher/launch.mjs`、`tests/verify-m1-pg-dockerfile.mjs`）。
- 同步 `shared/types.ts` 与 `miniprogram/utils/types.ts` 保持字节完全一致。

---

## 3. 验收标准与回归测试

1. **新增套件 `tests/verify-v25-synthesis-parity.mjs`**（并加入 `tests/verify-all.mjs`）：
   - 验证 `synthesis` 确定性体能推演：
     - 场景 A（非力量进步）：负荷不变但 RPE 从 9 降至 7 -> `efficiencyDeltaPct > 0`、`loadEfficiency` 提升、推演结论体现耐受与效率改善（非唯力量论）。
     - 场景 B（疲劳累积）：负荷持平/下降且 RPE 飙升 -> 正确判定 `fatigue_accumulation`。
     - 场景 C（肌群结构失衡）：大量胸肩推类 + 零背部拉类 -> 正确检出推拉失衡并给出补强背部/后链建议。
     - 场景 D（同条件测评聚合 & 周期联动 & 跨馆 403 隔离 & 非法日期 400）。
   - 验证馆长 `createStaff`（空手机号/纯空格手机号/重复账号 409）以及移动端 `gym_admin` 建教练成功 vs 普通 `coach` 403 vs 跨馆 403。
   - 验证移动端新增持平路由（`overview`、`calendar`、`draft`、`publish`、`exercises`、`templates`、`distribute`、`cycle/*`、`students`、`student/update`、`student/archive`、`synthesis`）全链路及权限隔离。
2. **前端与小程序实测**：
   - `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 全绿。
   - 微信 `wcc.exe` / `wcsc.exe` 编译零报错。
   - 隔离实例桌面端实测：馆长建教练、表现趋势无客观摘要/无晨起卡片、统一可视化报告导出 PDF/PNG、小程序教练端全功能导航与学员端隐藏训练计划。

---

## 4. 交接记录

（待 Stage 1 / Stage 2 / Stage 3 完成后按阶段追加）

### Stage 1（Codex）交接记录

2026-12-23 完成后端、共享契约和自动化回归，可接入 Stage 2 / Stage 3。

#### 实现与接入

- 新增 `server/synthesis.mjs` 和 `server/training-metrics.mjs`，在 `server/analytics.mjs`、`server/cycle-review.mjs`、`server/coach-tools.mjs` 中复用日期、组数、动作最佳、别名和肌群统计。采用纯规则计算，无外部模型调用，无表结构变更。
- Web 使用 `GET /api/coach/student/synthesis`，移动端使用 `GET /api/mp/coach/synthesis`。两端均传 `student/start/end`，可附加 `cycle`。含首尾 1–366 天，对比紧邻的等长上期。关联周期返回数字周数 `cycle.weeks` 和完整周期预览的 `cycle.version`，确认复盘后将该版本传给 `cycle/send-report`。版本过期返回 409，需重新预览。自选日期只影响统计，不改变发送的周期范围。
- 趋势接口保留原字段，增加 `radar/loadSeries/muscleRatios/deduction`。综合报告中的结构比位于 `muscleBalance.ratios`。16 场以内按场展示，超过 16 场按周一聚合，空周保留在 `weeklyRhythm`。动作里程碑是区间最佳，`delta` 对比上期最佳，不能一律标作历史新纪录。
- `server/server-core.mjs` 补齐 §2.3 路由、请求体上限和教练名单。沿用 `GET /api/mp/coach/me?day=YYYY-MM-DD`。归档名单仅给摘要，档案详情用 `profile`。在 `server/gyms.mjs`、`server/auth.mjs` 处理空白手机号、账号与手机号交叉查重、移动权限。移动端 `gym/*` 限本馆馆长，移动会话无超管权限。保留 Web 主责教练转交名下学员的既有权限。
- `shared/types.ts` 已逐字节复制至 `miniprogram/utils/types.ts`。健康检查、`launcher/launch.mjs` 和 `tests/verify-m1-pg-dockerfile.mjs` 对齐 API 2.5。`Dockerfile` 沿用通配复制并检查两个新模块存在。

#### 统计口径与限制

- 区间目标按 `ceil(周目标 × 天数 / 7)` 折算。仅最新发布版本计入计划，临场直记和加记不增加计划组数，组完成率分子只计已完成的计划组。连续达标周限定在报告区间内，末尾未结束的周未达标时保留此前连续周数。
- 单场效率为 `(完成组数 + 实际容量 kg / 500 + 无负重次数 / 10 + 计时秒数 / 30) / 课次 RPE`，区间取有效课次均值。缺失 RPE 仍计出勤，无可比基线时变化率返回 `null`。勾选但未记录实绩的组不推算容量、次数或时长最佳，原有 PR 算法保持兼容。
- 效率系数、推拉与上下肢超过 1.5 倍的偏多阈值、疲劳信号（平均 RPE 上升至少 1 且有评分的单场平均产出未增加）是本版个人对比规则。未分类动作计入总组数，六组占比合计可能小于 100%。专项计时按项目名识别竞速类，其他项目按数值提高计进步，自定义项目方向需教练复核。

#### 验证与待办

- 更新 `tests/verify-v22-mobile.mjs`，新增 `tests/verify-v25-synthesis-parity.mjs` 并注册至 `tests/verify-all.mjs`。覆盖五种阶段、负重/自重/计时、缺失实绩、16/17 场边界、测评别名和条件、周期版本、双端一致性、馆长管理、全链路排课分发、权限与冲突。
- Windows PowerShell 5.1、Node 24.20.0 串行执行 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all`，均退出 0，15/15 套件通过。微信 `wcc.exe` 和 `wcsc.exe` 均编译 7 页与 3 个组件，退出 0。测试使用独立 `.tmp-verify-all-*` 合成数据，未操作活库。
- PostgreSQL 及 Dockerfile 通过静态校验，未运行 PostgreSQL 实例或构建容器镜像。TASK-021 暂缓改动保留。Web 导出、移动导航和学员页面交互实测留待 Stage 2 / Stage 3。


### Stage 2 & Stage 3（Antigravity）交接记录

2026-12-25 完成 Web 教练端去冗余与可视化 PDF/PNG 报告中心、小程序教练端全功能持平及学员端隐藏计划查看，并通过全量验收。

#### 改动清单
- **Web 教练端（Stage 2）**：
  - [web-coach/app.tsx](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/app.tsx)：移除顶部手动「别名管理」入口；移除「体征与伤病档案」「状态监控」以及旧文本型「周期报告」「阶段训练摘要」「个人训练报告」按钮；在顶部展示角色胶囊（超管/馆长/教练），并在馆长侧边栏增加醒目的 `+ 新建 / 管理教练账号` 入口；在 `管理学员档案` 内保留极简的体重(kg)与未成年标记；接入统一的 `<TrainingReportModal />`（`训练报告与推演`）。
  - [web-coach/components/gym-panel.tsx](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/components/gym-panel.tsx)：将「教练团队账号管理（新建教练/馆长账号、各教练带教人数、停启用、重置密码）」置顶为第一卡片并拆出独立内联状态提示，避免出错或成功提示被滚动遮挡。
  - [web-coach/components/health-charts.tsx](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/components/health-charts.tsx) & [web-coach/components/student-analytics-panel.tsx](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/components/student-analytics-panel.tsx)：删除「客观摘要」纯文本区块与「晨起恢复、伤痛与体能测评」卡片；新增 5 维体能自比雷达图（本期 vs 上期）、推/拉比与上/下肢比结构均衡胶囊、双色肌群对比条、负荷效率指数曲线（单位 RPE 产出，非唯力量论），并支持一键直达可视化报告中心。
  - [web-coach/components/training-report-modal.tsx](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/components/training-report-modal.tsx)：整合周期/区间/阶段报告，支持自定义区间或关联训练周期、全图表化预览（5 维雷达、负荷×RPE 双轴、6 肌群对比、周出勤节律、同条件测评对比条、3 张规则推演卡）以及高分辨率 Canvas 2D **导出 PDF 报告**与**导出高清长图 (PNG)**，支持未成年人接收对象提示与周期报告发送。
  - [web-coach/components/coach-overview.tsx](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/components/coach-overview.tsx) & [web-coach/style.css](file:///D:/Antigrivity%20work%20place/bodywork%20训记/web-coach/style.css)：精简今日明细列（移除晨起恢复与伤病标签），补齐双主题图表与报告响应式样式。
- **微信小程序端（Stage 3）**：
  - 教练优先与学员端去计划查看：[miniprogram/app.ts](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/app.ts)、[miniprogram/utils/navigation.ts](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/utils/navigation.ts)、[miniprogram/pages/today/index.ts](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/pages/today/index.ts)、[miniprogram/pages/today/index.wxml](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/pages/today/index.wxml)、[miniprogram/pages/profile/index.wxml](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/pages/profile/index.wxml)、[miniprogram/pages/login/index.wxml](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/pages/login/index.wxml)：已登录教练账号自动直达教练工作台；登录页突出教练主力入口；学员端仅移除「今日」训练计划/动作目录跟练视图与「我的」中的「已发布训练周」，保留「成果」与「我的」基础结构待下一阶段规划。
  - 教练端全功能 Web 持平：[miniprogram/pages/coach/](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/pages/coach/index.ts) 升级为 4 主标签（`带课` / `总览` / `模板库` / `馆长管理或设置`）+ 学员内 3 子标签（`现场执行` / `排课编排` / `趋势与报告`），补齐今日总览看板与断练预警、新建/编辑/归档/恢复/解绑/代课学员管理、周历与完整日草稿编排发布/历史复制/模板导入导出/快捷多周周期、自定义动作库增删、模板批量发课、馆长建教练账号/启停/改密/重分配学员/品牌设置，以及非阻塞 `back`/`student`/`logout`。
  - 原生 Canvas 2D 视觉图与报告长图导出：[miniprogram/utils/canvas-charts.ts](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/utils/canvas-charts.ts)、[miniprogram/components/radar-chart/](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/components/radar-chart/index.ts)、[miniprogram/components/synthesis-poster/](file:///D:/Antigrivity%20work%20place/bodywork%20训记/miniprogram/components/synthesis-poster/index.ts)：实现 5 维体能雷达组件与高清 750×1480 推演报告长图（浅/深双主题、一键保存相册或转发微信）。

#### 验证输出
- `npm.cmd run typecheck`（Web + 小程序 strict 模式）：退出 0。
- `npm.cmd run build`（esbuild）：退出 0。
- `npm.cmd run verify:all`：**15/15 套件全部通过**（含 Playwright 浏览器实测 `m2-coach-ui`、微信 `wcc.exe` & `wcsc.exe` 编译 7 页 + 5 组件零报错、`v21-focus`、`v22-mobile`、`v25-synthesis-parity`）。
- 隔离性检查：`data/studio.sqlite` 未触碰；暂缓中的 `TASK-021` 文件原样保留未改动。

#### 遗留风险与后续
- 当前改动仅在本地完成，尚未 commit / push / 部署至 Render 或重新打包上传微信体验版（待用户确认后用隔离 release worktree 发布，继续排除 `TASK-021`）。
- PostgreSQL 与 Docker 镜像已通过静态校验，尚未在真实 PG 容器中跑端到端运行测试。

#### 2026-12-25 交接记录 · 教练总览与推演报告

- `server/analytics.mjs` 按学员和动作保留近七日最新 PR，同日优先正增量、再优先真实重量。个人记录与历史曲线保持完整。
- `server/synthesis.mjs` 每个动作按同指标对比上期，仅选一项计分。里程碑优先专项测评进步、其次动作突破，最多四项。效率文案和雷达分数最多一位小数，原始变化率精度不变。
- 更新 M1 统计、M2 看板与 V2.5 推演测试。通过隔离服务执行 `verify-m1-analytics-pr.mjs` 和 `verify-v25-synthesis-parity.mjs` 均通过。`npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 全部通过（15 个套件）。
- 未改 SQL 或前端源码。使用合成数据与临时 SQLite 实例，PG 仅做静态校验，未做真机复测。

#### 2026-12-25 交接记录 · V2.5.1 小程序双身份首屏、工作台精简与双端视觉质感升级（Antigravity）

- **小程序双身份首屏入口**：将 `miniprogram/app.json` 首页切至 `pages/login/index`，重构 `miniprogram/pages/login/{index.ts,index.wxml,index.wxss}` 为「我是教练 / 馆长」与「我是学员」双身份选择页；已登录教职/学员自动直达对应工作台，切换身份无学员 TabBar 闪烁。
- **统一工作台身份与管理页重构**：重构 `miniprogram/pages/coach/{index.ts,index.wxml,index.wxss}` 顶栏展示为「场馆名 + 极简身份徽标（馆长/教练）+ 切换身份」，四栏改为 iOS 分段控件（`带课 | 总览 | 模板 | 管理/账号`）；将「新增成员」收口为可折叠抽屉 + iOS 角色分段开关 + 动态按钮文案（创建教练账号/创建馆长账号），彻底消除双蓝按钮撞色与表单堆叠；员工列表改为点击「管理」展开改密与停用。
- **里程碑化繁为简**：结合 Codex 后端去重，小程序总览「近期突破」默认精选 Top 4（可展开全部），行内采用左动作/学员 + 右数值/绿色增量徽标；趋势与报告页增加精选「核心突破（最多 4 项）」，Web 报告弹窗与导出 PDF/PNG 同步精简数字小数位并展示精选突破卡片。
- **Web + 小程序双端高级感视觉升级**：在完整保留 `web-coach/theme.css` 与 `miniprogram/app.wxss` 基础浅/深双主题 Token 契约的前提下，将全局主按钮由高饱和亮蓝收口为克制石墨黑/象牙白（`--ink-btn`）、引入 iOS/Linear 质感分段控件与轻阴影卡片层次、Web 顶栏毛玻璃吸顶、PDF 导出升级深墨色标题栏。
- **验证结果**：
  - `npm.cmd run typecheck`（Web + 小程序 strict TS）：通过（0 报错）
  - `npm.cmd run build`（`web-coach/dist/app.js`）：通过
  - `npm.cmd run verify:all`：**15/15 套件全部通过**（含 Playwright 浏览器实测 `m2-coach-ui`、微信 `wcc.exe` & `wcsc.exe` 编译 7 页 + 5 组件 exit 0、`m3-miniprogram`、`v25-synthesis-parity`）
- **隔离性**：未触碰 `data/studio.sqlite` 与暂缓中的 `TASK-021` 文件；尚未 push 上云或重新打包体验版，待用户确认后发布。
