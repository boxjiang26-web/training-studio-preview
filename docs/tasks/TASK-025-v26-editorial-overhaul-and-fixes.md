# TASK-025 · Bodywork V2.6 编辑级报告重构、权限封口、双端质感升级与 P0/P1 缺陷修复

- **状态**：已完成并通过全量 15 项自动化回归与微信原生编译器验证（待用户确认后推送云端并打包体验版）
- **协作分工**：
  - **阶段 1（Codex）**：后端权限封口（馆长禁建/禁管同级馆长）、批量发课支持临时名单 `members[]`、`GET /api/gym/staff` 附带 `studentCount`、`server/synthesis.mjs` 与 `server/analytics.mjs` 彻底移除雷达/黑盒效率/阶段贴标/三段套话并输出干净的事实前后对照数据（`liftHighlights` + 精度收敛）、双端共享类型同步与后端回归测试。
  - **阶段 2（Antigravity）**：Web 端与小程序端编辑级 UI 重构（线性 1.75px SVG 图标、单主舞台 + 抽屉收口、阻尼分段滑块、所见即所得竖版报告预览与双端同构 PDF/PNG/Canvas 导出、深色模式徽标修复、标准字重 `500/600/700`）+ 全部 P0/P1 前端缺陷修复 + 小程序 `coach/index.ts` 拆薄与学员端双 Tab 收敛。
  - **阶段 3（全量验收）**：同步更新 E2E/小程序测试定位，`npm.cmd run typecheck` + `npm.cmd run build` + `npm.cmd run verify:all` 全绿，严格不碰 `data/studio.sqlite` 与暂缓中的 `TASK-021` 文件。

## 核心改动清单

### 一、后端与共享契约（Codex）
1. **馆长权限硬封口（[server/gyms.mjs](../../server/gyms.mjs)）**：
   - `/api/gym/staff/create` 与 `/api/gym/staff/attach`：当 `!session.isSuperadmin` 时，若 `body.role === 'gym_admin'` 一律拒绝（`403 仅平台管理员可设置馆长`）。
   - `updateStaff`（`/api/gym/staff/status`、`/api/gym/staff/reset-password`）：查询目标 `s.role`，当 `!session.isSuperadmin` 且目标 `role === 'gym_admin'` 时一律拒绝（`403 无法管理同级馆长账号`）。
   - `GET /api/gym/staff`：补充每名教职的 `studentCount`（未归档主责学员数），双端共用。
2. **批量发课无痕临时名单（[server/coach-tools.mjs](../../server/coach-tools.mjs)）**：
   - `POST /api/coach/distribute` 支持传 `team` **或** 直接传 `members: number[]`（1–200 名当前可见学员，不写入 `training_teams` 表）；两者二选一校验，防跨馆越权。
3. **事实报告引擎去黑盒化（[server/synthesis.mjs](../../server/synthesis.mjs)、[server/analytics.mjs](../../server/analytics.mjs)）**：
   - 彻底移除 `radar`、`deduction`（`phase / phaseLabel / phaseTone / headline / evidenceTags / cards / nonStrengthWins`）、`efficiency / efficiencyIndex / efficiencyDeltaPct` 等黑盒造词与套话。
   - `computeTrainingSynthesis` 输出干净、可核对的客观事实结构：
     - `student`、`gymBrand`、`startDay`、`endDay`、`priorStartDay`、`priorEndDay`
     - `overview`：`sessionsPlanned`、`sessionsCompleted`、`priorSessionsCompleted`、`adherencePct`、`completedSets`、`plannedSets`、`setCompletionPct`、`totalVolumeKg`、`priorVolumeKg`、`volumeDeltaPct`（最多 1 位小数）、`avgRpe`、`priorAvgRpe`、`rpeDelta`（最多 1 位小数，杜绝 `-0`）、`streakWeeks`、`activeDays`
     - `liftHighlights`（最多 4 项主项真实前后对照）：`{ name, unit, priorValue, priorDay, currentValue, currentDay, delta, reps, avgRpePrior, avgRpeCurrent }`，优先有明显进步与高代表性的负重/自重/计时动作，每个动作去重仅出现 1 次。
     - `assessments`：同条件专项测评前后对照（按 `metric + unit + condition` 精确对比，秒数类保留最多 2 位小数以防 `-0.04s` 舍入失真）。
     - `milestones`（最多 4 项）、`muscleBalance`（六大肌群分布 + 比例，供教练趋势页与报告可选开关使用）、`loadSeries`（仅保留 `day / label / sessions / sets / volumeKg / rpe`）、`weeklyRhythm`、`cycle`。
   - `computeStudentAnalytics` 同步移除 `radar`、`deduction` 返回字段（保留 `loadSeries`、`muscleComparison`、`muscleRatios`、`weeklyRing`、`streakWeeks`、`volumeSeries`、`rpeSeries`、`e1rmSeries`、`latestE1rms`、`personalRecords`、`assessments`、`hasTimedWork`）。
   - 同步更新 `shared/types.ts` 与 `miniprogram/utils/types.ts`（保持逐字节一致）。
   - 更新并新增后端回归用例：`tests/verify-m1-saas-auth.mjs`（馆长禁建/禁管馆长）、`tests/verify-v25-synthesis-parity.mjs`（事实报告结构 + 临时名单无痕批量发课 + 精度验证）。

### 二、前端双端重构与 P0/P1 修复（Antigravity）
- Web 端：线性 SVG 图标库、侧滑抽屉 + 阻尼滑块、WYSIWYG 竖版报告弹窗与 PDF/PNG 导出（含可选肌群条、修复 `-0` 格式化及弹窗日期/周期/寄语状态同步）、移除总览旧低状态/主客观偏差告警条、馆长端隐藏馆长选项、清理废弃 CSS 与非标字重。
- 小程序端：拆分 `pages/coach/`、修复 `cleanDraftItems` 保护 `setTargets/method/groupId/tempo` 与删空数量回弹 Bug、批量发课支持无痕临时名单与已有分组、补齐 `switchSubTab`/`pickPlanDay` 未保存校验、排课搜不到就地建动作、总览补 `painAlerts`、管理页显示带教人数与跨馆关联（仅教练）且隐藏馆长角色、报告补 `近 14 天` 与自定义日期、对齐 WYSIWYG Canvas 报告长图、清理 `quickReady` 与旧 `stage-summary` 死代码、深色登录徽标修复、学员端收敛为 `成果 / 我的` 双 Tab 并清空 `today` 死代码与 8 秒轮询。

## 阶段 1 交接记录（Codex，2026-12-25）

- 馆长仅可创建和关联教练，禁止停用或重置同馆馆长账号。教职列表按馆统计未归档主责学员数。
- Web 与小程序发课均支持临时名单。分组和名单必须二选一，重复编号或格式错误返回 400，包含不可见学员整批返回 403。临时发课不写分组，原分组报告查询保留。
- 报告与趋势移除雷达、推演及效率字段。实测主项按动作去重，最多 4 项。无上期同指标记录时，以本期首次实测对照后续最佳。同步调整 training-metrics.mjs 的实测最佳组取值，同重量取最高次数。专项差值保留两位，百分比保留一位，消除负零。
- 双端类型逐字节一致。按阶段 1 最新接口指令，LiftHighlight 使用 kind 区分指标，不含清单草案中的 avgRpePrior 和 avgRpeCurrent。阶段 2 需同步替换旧字段引用。
- 六套回归分别通过 withServer(dir, work) 使用独立 .tmp-verify-* 目录，运行后已清理。另通过双端类型字节比对及 git diff --check。

```text
PASS verify-m1-saas-auth
PASS verify-m1-tenant-isolation
PASS verify-m1-training-invariants
PASS verify-m1-analytics-pr
PASS verify-m1-pg-dockerfile
PASS verify-v25-synthesis-parity
```

- PostgreSQL 与 Dockerfile 仅做静态验证，未连接真实 PostgreSQL。前端类型检查、构建、UI 和全量验收留至后续阶段。未修改 TASK-021 文件或活库，未提交 Git。

## 阶段 2 / 阶段 3 交接记录（Antigravity，2026-12-25）

### 修改清单
1. **后端微修（[server/gyms.mjs](../../server/gyms.mjs)）**：调整 `/api/gym/staff/create` 与 `/api/gym/staff/attach` 校验顺序，先校验角色枚举合法性（400），再校验非超管禁止设置 `gym_admin`（403）。
2. **Web 教练端编辑级重构（[web-coach/](../../web-coach/)）**：
   - 新增 [web-coach/components/icons.tsx](../../web-coach/components/icons.tsx) 统一 `1.75px` 线性 SVG 图标；升级 [controls.tsx](../../web-coach/components/controls.tsx) 支持 `200ms` 阻尼滑动分段控件与右侧抽屉（`variant="drawer"`）。
   - 重写 [training-report-modal.tsx](../../web-coach/components/training-report-modal.tsx) 为双栏所见即所得（WYSIWYG）编辑级阶段小结（教练手记置顶留空隐藏、1 条出勤进度锚点、专项实测与主项动作 Before→Now 卡片、可选部位分布条默认关闭、同步导出 PNG 长图与 PDF；修复 `-0` 符号、短跑 2 位小数精度及重开/切周期状态残留）。
   - 精简 [student-analytics-panel.tsx](../../web-coach/components/student-analytics-panel.tsx)、[health-charts.tsx](../../web-coach/components/health-charts.tsx)、[coach-overview.tsx](../../web-coach/components/coach-overview.tsx)、[gym-panel.tsx](../../web-coach/components/gym-panel.tsx) 与 [style.css](../../web-coach/style.css) / [workout.css](../../web-coach/workout.css)：彻底移除五维雷达、负荷效率指数、推演套话与总览旧低状态/主客观偏差条；馆长视图隐藏馆长角色与同级馆长管理按钮并显示带教人数；统一标准字重 `500/600/700`。
3. **微信小程序端模块化重构与全量修复（[miniprogram/](../../miniprogram/)）**：
   - 删除废弃组件 `miniprogram/components/radar-chart/`；重写 [canvas-charts.ts](../../miniprogram/utils/canvas-charts.ts) 的 `drawSynthesisReportPoster` 与 [synthesis-poster/](../../miniprogram/components/synthesis-poster/) 实现与 Web 端 1:1 对齐的编辑级纸面长图（动态高度、零深蓝横幅、零雷达与套话、支持 `includeMuscles` 开关与轻触震动反馈）。
   - 学员端收敛为 `成果 / 我的` 双 Tab（[app.json](../../miniprogram/app.json)、[navigation.ts](../../miniprogram/utils/navigation.ts)），将 [pages/today/](../../miniprogram/pages/today/) 剥离 940+ 行死代码与 8 秒轮询收敛为极简重定向壳；修复 [pages/profile/index.ts](../../miniprogram/pages/profile/index.ts) `openCoach()` 切回教练端与 [pages/login/index.ts](../../miniprogram/pages/login/index.ts) 联调地址保存及深色徽标对比度（`--ink-badge-bg`）。
   - 将原 1,877 行 [pages/coach/index.ts](../../miniprogram/pages/coach/index.ts) 拆分为 [api.ts](../../miniprogram/pages/coach/api.ts)、[helpers.ts](../../miniprogram/pages/coach/helpers.ts) 与瘦身主文件，清理 `quickReady` 与旧 `stage-summary` 死代码；落齐无损草稿编辑（保护 `setTargets / method / groupId / tempo` 及删空数量自由输入）、无痕临时名单批量发课、未保存拦截、搜不到就地新建自定义动作、总览 `painAlerts`、管理页仅教练创建/跨馆关联/带教人数、`近 14 天` 与自定义日期、WYSIWYG 阶段小结卡片与线性 SVG 图标 + 滑动分段控件。
4. **自动化验收更新（[tests/](../../tests/)）**：更新 `verify-m2-coach-ui`、`verify-m3-miniprogram`、`verify-m4-canvas-poster`、`verify-v21-focus`、`verify-v22-mobile`，新增无损草稿、无痕批量发课、馆长界面权限封口与 WYSIWYG 报告全链路回归。

### 验证结果（全部零报错通过）
- `npm.cmd run typecheck`（`typecheck:web` + `typecheck:mp`）：Exit 0
- `npm.cmd run build`：`web-coach/dist/app.js` 1.4mb，Exit 0
- `npm.cmd run verify:all`：**15 / 15 PASS**，且微信原生编译器 `wcc.exe 7 pages + 4 components, exit 0`、`wcsc.exe 7 pages + 4 components, exit 0`
- `data/studio.sqlite` 与暂缓中的 `TASK-021` 动作视频相关改动均保持原样未受影响。

### 遗留事项
- 真机微信视觉手感（含 `-webkit-mask-image` 图标与暗黑模式长图导出）待打包小程序体验版后由用户在真机二次确认；PostgreSQL 仅做静态校验，待推送 Render 后在云端实测。
