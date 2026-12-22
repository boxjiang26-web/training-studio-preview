# TASK-022 · Bodywork V2.3 现场手感、横向肌群对比、代课协管与安全底线

## 背景与目标（经 3 轮 Grilling 对齐冻结）

- **平台分工**：手机端专注微信小程序（学员端 + 轻现场教练端），电脑端专注 Web 教练端。
- **核心目标**：在不破坏 V2 既有不变量和暂缓视频专项（`TASK-021`）的前提下，围绕「健身房现场零卡点体验」「客观无鸡汤数据对比」「同馆代课协管」「多场馆安全底线」完成 V2.3 升级，并与已完成的双向排期（计划顺延/回退天数）合批发布。
- **明确不做**：不引入任何 AI / 私信功能；不动 `TASK-021` 暂存视频文件；移动端教练端不修改处方结构（不增删动作/组数）；不统计/对比总课时长或组间休息时长。

---

## Stage 1 · 核心后端、共享计算与双库回归（由 Codex 负责）

### 1. 同馆代课 / 一学员多教练显式协管（SQLite & PostgreSQL 双库同步）
- `server/schema.mjs` 新增 `student_coaches` 表及索引：
  ```sql
  CREATE TABLE IF NOT EXISTS student_coaches(
    student_id INTEGER NOT NULL REFERENCES students(id),
    coach_user_id INTEGER NOT NULL REFERENCES users(id),
    gym_id INTEGER NOT NULL REFERENCES gyms(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY(student_id, coach_user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_student_coaches_gym_coach ON student_coaches(gym_id, coach_user_id);
  ```
  同步更新 `tests/verify-m1-pg-dockerfile.mjs` 表数量断言（20 → 21）与升级白名单。
- `server/scope.mjs`：
  - `studentScope()` 对 `coach` 角色放行 `s.coach_user_id = ? OR EXISTS(SELECT 1 FROM student_coaches sc WHERE sc.student_id = s.id AND sc.gym_id = s.gym_id AND sc.coach_user_id = ?)`。
  - `visibleStudents()` / `studentInfo()` 补充 `isSubstitute`（当前会话教练非主责教练时为 `true`）及 `substituteCoaches: Array<{ id: number; displayName: string }>`。
  - 新增主责/馆长校验：归档/恢复归档、解绑小程序、变更主责教练、修改协管名单仅限 `isSuperadmin`、`gym_admin` 或该学员主责教练操作；协管教练返回 `403`。
- `server/coach-tools.mjs` 新增路由：
  - `GET /api/coach/gym-coaches`：返回当前活跃场馆在职教练列表（`coach`/`gym_admin` 均可读取，用于勾选代课教练）。
  - `POST /api/coach/student/coaches`：`{ student, coachUserIds: number[] }`，主责教练或馆长原子替换该学员的同馆代课教练列表（自动排除主责教练自身，校验所有人均属本馆在职员工）。
  - 变更主责教练（`POST /api/gym/students/reassign`）时清理新主责教练在 `student_coaches` 中的冗余记录。

### 2. 多场馆 SaaS 与认证安全底线
- **活跃场馆停用/员工停用防锁死**（`server/auth.mjs`、`server/gyms.mjs`）：
  - `resolveSession()` 在 `activeGymId` 失效但用户仍有其他有效 `memberships` 时，不再直接抛 403 锁死，而是自动回退到首个有效 membership（注意：不直接在只读事务内写库，由 `switch-gym` 持久化）；同时在 `admin/gyms/status` 停用场馆及 `gym/staff/status` 停用员工时清理受影响会话的 `active_gym_id`。
- **已有教练加入第二家场馆**（`server/gyms.mjs`）：
  - 新增 `POST /api/gym/staff/attach`（`{ identifier, role }`），允许馆长将平台内已有账号（非超管、未停用）按精确账号/手机号绑定至本馆 `gym_staff`（不改密码，已在本馆返回 409）。
- **归档学员恢复防死锁**（`server/coach-tools.mjs`）：
  - 恢复归档（`archived: false`）若发现同馆已有另一活跃档案绑定了相同 `user_id`，自动将恢复档案的 `user_id` 置空（保留全部历史训练记录）并返回 `unboundDueToConflict: true`，避免撞 `students_active_user` 唯一索引死锁。
- **登录/绑定码限流与异步 `scrypt`**（`server/auth.mjs`）：
  - `hashPassword` / `verifyPassword` 改为异步 `scrypt`（不阻塞事件循环）。
  - 为 `/api/auth/coach/login`、`/api/mp/coach/login`、`/api/mp/auth/bind` 增加内存滑动窗口限流（同 IP + 标识在 15 分钟内连续失败 ≥ 20 次返回 `429`，登录/绑定成功自动清零；不影响正常测试流程）。
- **自定义动作删除引用保护**（`server/strength.mjs`）：
  - `POST /api/coach/exercises/delete` 删除前检查本馆未归档学员的 `drafts`、本馆 `training_templates` 与未发布 `cycle_weeks` 是否引用了该动作名；若存在引用且未传 `force: true`，返回 `409` 并提示引用位置。

### 3. 共享计算引擎升级（`shared/` 与 `miniprogram/utils/` 双份镜像一致）
- **全自重动作自动识别带入体重**（`shared/strength-calc.ts` & `miniprogram/utils/strength-calc.ts`）：
  - 新增 `isFullBodyweightExercise(name: string): boolean`：识别全自重悬垂/支撑动作（内置 9 项：`正握引体向上`、`反握引体向上`、`窄握引体向上`、`宽握引体向上`、`对握引体向上`、`负重引体向上`、`双杠宽距臂屈伸`、`双杠窄距臂屈伸`、`双力臂`，以及名称含 `引体向上`/`双杠臂屈伸`/`双力臂` 且不含 `辅助`/`器械`/`坐姿`/`绳索`/`龙门架`/`弹力带`/`肩胛` 的自定义动作）。
  - 新增 `resolveDefaultBodyweightLoad(name: string, bodyWeightKg?: number | null): number | null`：命中且 `bodyWeightKg > 0` 时返回四舍五入一位小数的体重（`kg`），供排课与记录自动预填，用户可直接增重（加挂片）或减重（辅助减重）。
  - `createInitialSetLogs` 支持可选 `options?: { bodyWeightKg?: number | null; latestE1rms?: Record<string, number> }`：当处方为 `%1RM` 且有 `latestE1rms[item.name]` 时预填换算后的建议重量；当为全自重动作且 `weight == null` 且有 `bodyWeightKg` 时预填体重（不影响历史已有 `set_logs` 和 `startedExerciseRows` 判定）。
- **6 大主肌群映射模块**（新增 `shared/muscle-groups.ts` 并镜像到 `miniprogram/utils/muscle-groups.ts`，在回归测试校验两端一致性）：
  - 定义 `MACRO_MUSCLE_GROUPS = ['胸', '背', '臀腿', '肩', '手臂', '核心']`。
  - 结合 `catalog.json` 21 个细分肌群与自定义动作 `muscles` 文本，按主肌群优先级（避免卧推被归到三头、引体被归到二头、深蹲被归到核心）映射每个动作至 1 个主肌群（未匹配归入 `其他` 且仅在有数据时出现）。

### 4. 统计引擎、宽松周期复盘、上次实绩与晨起校准
- **修复负重计时动作 PR 静默跳过**（`server/analytics.mjs`）：`item.unit === '秒'` 时无论是否填写负重，均正常记录 `max_duration` PR。
- **横向 6 大肌群对比**（`server/analytics.mjs` `computeStudentAnalytics` 返回 `muscleComparison`）：
  - 汇总当前统计周期与上一等长周期的各主肌群客观指标：`sets`（有效完成组数）、`prevSets`、`setsDelta`、`volumeKg`（总容量）、`prevVolumeKg`、`volumeDeltaPct`、`durationSec`（仅 `unit === '秒'` 动作的完成维持秒数之和，绝不含组间休息）、`prevDurationSec`、`durationDeltaSec`、以及肌群下各动作明细 `exercises[]`。
  - 返回 `hasTimedWork: boolean`（当前或上周期任一肌群 `durationSec > 0` 为 `true`），前端据此决定是否显示「静力/计时（秒）」第 3 切换项。
- **上次成绩查询（渐进超负荷）**（`server/server-core.mjs` & `server/analytics.mjs`）：
  - 新增 `latestPerformancesFor(db, studentId, beforeDay)`：按 `plan.day < beforeDay` 扫描最近完成的 `feedback`（按日期倒序），为每个出现过的动作提取最近一次有效实绩 `{ day, sets, summary }`（如 `80kg × 8/8/7` 或 `12/10/10次`）。
  - Web `GET /api/day` 返回当前学员全量 `previousPerformances`（及 `studentBodyWeightKg`），使教练排课时选中任意动作都能直接看到上次实绩并一键「沿用上次」；`GET /api/mp/day` 和 `GET /api/mp/coach/day` 返回当天课表动作对应的 `previousPerformances`、`studentBodyWeightKg`、`latestE1rms`。
- **晨起状态 1 秒轻触与主客观背离校准**（`server/readiness.mjs`、`server/analytics.mjs`、`server/server-core.mjs`）：
  - `POST /api/mp/readiness` 与新增 `POST /api/mp/coach/readiness` 在兼容原有 4 项 `1–5` 分的基础上，新增支持 `{ level: 'good' | 'normal' | 'tired', reasons?: ('sleep' | 'soreness' | 'fatigue' | 'mood')[], note? }` 映射写入现有 4 列（`good -> 5/5/5/5`、`normal -> 4/4/4/4`、`tired -> 选中原因=2，其余=3，未选原因默认 2/2/2/3`），零表结构改动。
  - `computeCoachOverview` 与 `computeStudentAnalytics` 新增 `divergenceAlerts[]`：比对近 7 日主观晨起分与同日/后续客观训练表现，识别 `overreporting`（主观 ≥ 4.5 但 RPE ≥ 9 或同动作同重次数下滑 ≥ 2）和 `underreporting`（主观 ≤ 2.5 但完成率 ≥ 90% 且 RPE ≤ 8 或破 PR）。
- **宽松时间窗周期复盘**（`server/cycle-review.mjs`）：
  - `reviewWeeks()` 对每个已发布周期周 `[weekStart, weekStart + 6]` 汇总该周区间内**所有实际已发布与已完成的日计划**（不再仅按 `cycle_weeks.days` 原定 `dayOffset` 查表），使顺延/回退在周期内调换训练日后，周完成课次、组数、RPE、容量与 topE1rms 均真实准确。
- **已完成日战报回看与小程序教练端接口补齐**（`server/server-core.mjs`）：
  - 新增 `GET /api/mp/session-summary?day=YYYY-MM-DD`：对任意已完成训练日（含教练代结课）实时汇总战报所需完整数据（`id, day, studentId, studentName, gymBrand, totalVolumeKg, completedSets, plannedSets, totalDurationSec, isBodyweightOnly, rpe, exercises, newPrs, weeklyRing, streakWeeks`），让学员可随时重开课后总结与战报长图。
  - `/api/mp/coach/me?day=` 补充 `inProgress`（状态区分 `训练中`/`待训练`/`已完成`/`未排课`）、`injuryTags`、`lowReadiness`、`readinessScore`、`isSubstitute`、`bound`。
  - `/api/mp/coach/day` 补充 `studentProfile`（含 `weightKg`、`injuryTags`、`injuryNotes`）、`readiness`、`previousPerformances`、`latestE1rms`、`isSubstitute`。
  - 手机教练端开放 `POST /api/mp/coach/bind-code`（现场生成 6 位绑定码）与 `POST /api/mp/coach/readiness`（热身时顺手代选状态）。

---

## Stage 2 · Web 教练端与微信小程序端 UX 升级（Antigravity 主导 / 协同收尾）

### 1. Web 教练端（聚焦桌面效率）
- **排课渐进超负荷**：[PrescriptionEditor](file:///D:/Antigrivity%20work%20place/bodywork%20%E8%AE%AD%E8%AE%B0/web-coach/components/prescription-editor.tsx) 动作行展示「上次实绩」+ 一键「沿用上次」填入处方；添加全自重动作时若有学员体重自动预填 `kg` 且可自由增减；修复 `qty` 清空立刻触发自动保存报错与 `0.25kg` 小数被截断问题。
- **横向 6 大肌群对比与主客观背离**：[StudentAnalyticsPanel](file:///D:/Antigrivity%20work%20place/bodywork%20%E8%AE%AD%E8%AE%B0/web-coach/components/student-analytics-panel.tsx) 引入单卡横向 6 大肌群对比（默认切换「有效组数 / 总容量」，有计时动作时动态显示「静力/计时（秒）」，点击可展开肌群动作明细）；[CoachOverview](file:///D:/Antigrivity%20work%20place/bodywork%20%E8%AE%AD%E8%AE%B0/web-coach/components/coach-overview.tsx) 展示主客观背离提示并修正今日进度展示（如 `已完成 X · 待练 Y`）。
- **代课协管与多馆管理**：侧边栏学员管理支持勾选本馆「代课/协管教练」并展示「代课」标识；馆长面板支持「关联已有教练账号」；为高危操作（解绑/归档/停用/删团队/删模板）补齐二次确认；登录页取消受控禁用按钮避免拦截自动填充；`day-editor` 顺延/回退天数输入框补齐显式 `aria-label`。

### 2. 微信小程序学员端（聚焦健身房手感与留存）
- **修复 P0 录入与离线问题**：修复 `20.` 吞小数点问题；本地缓存 `PublishedPlan` 支持地库冷启动查看并暂存当日课表；允许离线退出登录；禁止 0 组误点结课（提示确认或阻断）。
- **专注训练减负与自适应**：
  - 全自重动作自动预填体重（自由加减），`%1RM` 预填换算重量不再显示误导性 `"自重"`；非负重纯自重/计时动作隐藏多余重量行；负重动作增加 `±2.5` / `±5`（或 lb 对应）快捷步长与「沿用到后续组」；计时动作增加组内倒计时器。
  - 每组显示客观参照（`上次：80kg × 8`，无鸡汤）；最后一组完成不再触发休息计时器遮挡结课页；休息计时改 `m:ss` 并按绝对时间戳计算避免锁屏/切后台失准。
- **课前 1 秒轻触状态**：将「今日」晨起状态简化为仅训练日课前 1 秒 3 档轻触（`满电` / `正常` / `偏累`，点`偏累`展开原因，可忽略不拦路），低分仅给客观热身验证提示不给鸡汤。
- **成果页与战报闭环**：
  - 「今日」已完成日期新增「查看训练战报」入口，经 `/api/mp/session-summary` 随时重开总结与战报长图。
  - 消除 `连续 0 周达标` 和纯自重课 `0 kg 总吨位` 挫败展示（改为客观展示完成组数/维持时长）；不因 `onShow`/切换范围清空画布闪烁；引入与网页端同构的单卡横向 6 大肌群对比；把「周期报告」上移至「成果」页；给 TabBar 增加简洁图标；将「进入教练工作台」低调置于「我的」底部而非醒目右上角。

### 3. 微信小程序教练工作台（轻现场执教）
- **现场安全上下文**：学员列表区分 `训练中` / `待训练` / `已完成` / `未排课` 并展示伤病角标、低恢复预警、`代课` 标签；学员详情页顶部展示伤病标签/备注、今日状态（支持教练热身时 1 秒代选）以及完整疼痛分数 `painFlags.level` + 格式化部位。
- **现场提效与容错**：支持现场生成 6 位绑定码；动作/组次展示处方目标重量/RPE/热身标记与「上次实绩」；修复小数点吞字、单次断网后轮询永久死亡、以及未同步编辑导致返回/退出死锁问题；保持不改处方结构。

---

## 验收门禁
1. `npm.cmd run typecheck`、`npm.cmd run build` 零报错。
2. `npm.cmd run verify:all` 全量套件通过（含双库 Schema 校验、代课越权与协管权限回归、多馆防锁死、限流、归档恢复、全自重自动体重、横向肌群对比、宽松周期复盘、主客观背离、战报回看、小数/离线/轻触状态等新增覆盖）+ 微信原生 `wcc`/`wcsc` 编译通过。
3. 隔离合成实例 `agent-desktop` 实测验收通过，零污染 `data/studio.sqlite`。

## 交接记录 · 2026-12-22 · Codex · Stage 1

- 已完成双库第 21 张表 `student_coaches`、同馆协管及主责权限、多馆会话回退和账号关联、异步 scrypt、失败限流、恢复归档冲突处理及动作删除引用保护。服务与启动器同步到 API 2.3，Dockerfile 现有复制范围已覆盖全部依赖。
- 已完成双端共享计算与类型镜像、上次实绩、计时 PR、肌群对比、轻触状态与背离提醒、整周复盘、战报回看及移动教练接口。肌群基线取本期开始前相同天数，背离按最近一次晨起与随后首次训练匹配。Stage 2 请给 `createInitialSetLogs` 和 `startedExerciseRows` 传入相同的 `{ bodyWeightKg: studentBodyWeightKg, latestE1rms }`。
- `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 通过。隔离 SQLite 合成实例 13/13 套件通过，含新增 `verify-v23-backend`。微信原生 wcc、wcsc 均编译 7 页和 3 组件，退出码 0。
- PostgreSQL 与 Docker 仅做静态校验。限流计数保存在单进程内，多实例部署需协调计数。页面改动、离线体验与桌面交互验收留给 Stage 2。未改 TASK-021 或活库。

## 交接记录 · 2026-12-22 · Antigravity · Stage 2 与全量验收

- **Web 教练端（Stage 2A）**：
  - `web-coach/components/day-editor.tsx`、`prescription-editor.tsx`、`workout-recorder.tsx`：接入 `{ bodyWeightKg, latestE1rms }` 到 `startedExerciseRows` 与初始预填；排课行内展示「上次实绩」与一键「沿用上次」，全自重动作自动带入体重（支持自由增减），修复 `qty` 清空回弹与 `0.25 kg` 精度截断，补齐顺延/回退输入框显式 `aria-label`。
  - `web-coach/components/student-analytics-panel.tsx`、`coach-overview.tsx`、`style.css`：新增单卡横向 6 大肌群对比（默认切换「有效组数 / 总容量 (kg)」，仅存在计时动作时动态显示「静力/计时 (秒)」，可展开动作明细）；消除 `连续达标 0 周` 展示；新增「主客观状态偏差」提醒并修正今日进度汇总文案（`已完成 X · 待练 Y`）；状态趋势滑块更名为「课前状态分」。
  - `web-coach/app.tsx`、`roster.tsx`、`components/gym-panel.tsx`、`components/admin-panel.tsx`、`coach-desk.tsx`：落地同馆「代课/协管教练」勾选与 `代课` 标识、馆长「关联已有教练账号」表单、高危操作二次确认（解绑/归档/停用/删团队/删模板）及登录页自动填充兼容。
  - `server/auth.mjs`：对异步 `scrypt` 增加串行队列 `scryptQueue`，在高并发下将原生 `libcrypto` 堆峰值收敛在约 16 MB，避免低内存宿主 OOM。
- **微信小程序端（Stage 2B）**：
  - `miniprogram/pages/today/`、`utils/storage.ts`、`utils/api.ts`、`utils/navigation.ts`、`utils/canvas-charts.ts`、`pages/workout-complete/`：支持地库断网离线课表缓存与离线退出登录；修复 `20.` 小数点吞字、最后一组误弹休息计时器、0 组误结课提示；专注训练页按动作自适配重量区（全自重带入体重、`%1RM` 预填换算重量、负重 `±2.5/±5` 步长与「沿用到后续组」、计时动作组内倒计时、`m:ss` 绝对时间戳休息钟、行内「上次实绩」）；课前 1 秒三档状态轻触（`满电/正常/偏累` + 客观热身提示）；已完成日支持通过 `GET /api/mp/session-summary` 随时回看战报长图，并消除 `连续 0 周达标` 与纯自重 `0 kg` 挫败感。
  - `miniprogram/pages/progress/`、`profile/`、`login/`、`app.json`、`assets/tab-*.png`：成果页新增同构 6 大肌群横向对比卡片与周期报告入口、消除切页刷新闪烁、为底部 3 Tab 新增 81×81 极简 PNG 图标、将教练入口收拢至「我的」底部、`type="number"` 绑定码键盘与安全索引边界。
  - `miniprogram/pages/coach/`、`typings/wx.d.ts`：轻现场教练工作台按 `训练中 / 待训练 / 已完成 / 未排课` 排序并展示伤病、低恢复预警、`代课` 标签与前/后日切换；详情页顶部集中展示伤病备注、课前状态 1 秒代选、现场生成与复制 6 位绑定码、完整疼痛等级 `painFlags.level`、逐组处方目标与「上次实绩」；修复小数输入、单次断网轮询中断与未同步修改导致退出卡死；保持不修改处方结构。
- **验证结果**：
  - `npm.cmd run typecheck`、`npm.cmd run build` 零报错。
  - `npm.cmd run verify:all` 全量 **13/13** 自动化回归通过（含新增 Stage 2B 小数/离线/轻触状态/战报回看/移动发码/TabBar PNG/纯自重战报用例），微信原生 `wcc.exe` 与 `wcsc.exe` 编译 7 页 + 3 组件退出码 0。
  - 隔离合成库 `agent-desktop` 实测通过：排课页 94 项交互控件 0 项未命名，`沿用上次`、`主客观偏差`、`incrementor:回退天数` UIA 名称、以及无计时动作时隐藏「静力/计时」按钮的 `肌群横向对比` 均符合预期；临时目录已自动清理，未触碰 `data/studio.sqlite` 与暂缓的 `TASK-021` 视频文件。
- **遗留事项**：所有改动保留在本地工作区，尚未 `git commit` / `push`、部署 Render 或上传微信体验版（待用户确认后发版）；PostgreSQL 仍仅完成静态校验，待云端部署时实库验证。
