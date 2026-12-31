# TASK-030：V2.12 小程序专注带练一屏紧凑与重量/次数延续 + Web 教练端 V2.11 完整视觉同步

> **状态**：已完成开发与异构交叉验收（21/21 全绿，待确认提交推送与微信小程序 `2.2.14` 上传）  
> **来源**：Excel `problems and advanced/迭代问题与改进.xlsx` 新增工作表 `261230`（2 项小程序现场带练优化）+ Web 教练端（`web-coach/`）完整同步 V2.11 视觉与交互体验（选项 B）+ 吸收 V2.11 阶段 3 遗留的 2 条微 P2  
> **隔离与红线**：严禁修改 `data/studio.sqlite`；严禁引入双向聊天/私信或 AI 依赖；零数据库 Schema 变更，保持 SQLite 与 PostgreSQL 双库一致；凡新增静态资源必须同步更新 `server/server-core.mjs` 的 `STATIC_FILES` 与 `Dockerfile` 的 `COPY` 清单；全链路思考强度 ≤ High；审查模型不得与开发模型一致。

---

## 1. 目标范围

### Part A：小程序端 `261230` 现场带练 2 项精细优化 + 2 条 V2.11 P2 收口

1. **记录训练（专注带练区）字号与图标缩小、尽量一屏显示**（`miniprogram/pages/coach/index.{wxml,wxss}`）：
   - 聚焦 `in-session` 专注带练模式（`.focus-card` 及上方学员/动作切换条）：
     - 收紧 `.focus-card` 内边距、`.focus-heading` 高度、`.focus-title` 字号、`.focus-arrow` 尺寸、`.set-rail` / `.set-chip` 高度、`.target-box` 内外边距、`.weight-head` 与 `.reps-title` 高度；
     - 将负重/次数两排步进器收紧为紧凑单行高密布局（`.step-btn / .quick-btn` 缩小字号与高度至 `72–76rpx`、`flex: 0 0 82–88rpx`，`.step-input` 高度 `80–84rpx`、字号 `36–40rpx`，取消 `max-width: 360px` 时把输入框折到上一行的双排占高，改为弹性等比压缩保持单行）；
     - `.complete-cta` 适当收紧高度（`82–86rpx`）、字号（`29rpx`）与完成图标（`ico-sm` / `24–26rpx`）；
     - 将「套用到后续组」按钮布局紧凑整合，避免额外占一行。
   - **验收目标**：在常见手机视口（375×667 / 390×844）下，动作标题 + 组次条 + 目标 + 负重步进 + 次数/时长步进 + 完成本组按钮尽量同屏可见，调控负重与次数时无需上下反复滚动；同时保持各按钮清晰可点、无文字裁切、无横向溢出。
   - 同步更新 `tests/verify-v211-mp-theme-focus.mjs` 中原先校验 `.quick-btn { min-width: 48px; min-height: 48px }` 的旧静态断言为新紧凑规范。

2. **同一动作套用/延续到后续未完成组：重量 + 次数/时长同步延续**（小程序 `miniprogram/pages/coach/index.{ts,wxml}` + Web `web-coach/components/workout-recorder.tsx` 双端对齐）：
   - **入口全动作可见**：不再把「套用到后续组」限制在 `wx:if="{{focusShowWeight}}"` 内部；只要当前动作存在后续组（`focus.set + 1 < focusMove.sets`），无论负重动作、纯自重动作还是计时类动作，均展示「套用到后续组」（负重动作仍在负重行头部，纯自重/计时动作放在次数/时长行头部右侧，零额外增高）。
   - **同步延续规则**：
     - 若当前组 `weight == null && reps == null`，提示 `请先输入参考重量或${unit === '秒' ? '时长' : '次数'}`；
     - 仅作用于 `idx > set && !entry.done` 的后续**未完成**组（绝不覆盖已完成组，绝不将后续组标记为 `done: true`）；
     - 当 `current.weight != null` 时延续 `weight` 与 `unit` 并同步更新 `weightTexts[exercise][idx]`；
     - 当 `current.reps != null` 时延续 `reps`（对计时类即延续秒数）；
     - **严守 V2.10 防假成绩不变量**：延续后的后续未完成组仍保留参考态（`prefilled: true, userEdited: false`——若该组原本已有教练手填值怎么处理需在前置审校中明确边界：默认若目标组未完成，套用动作是教练显式发起的覆盖操作，覆盖 `weight` / `reps` 并保持 `done: false`、`prefilled: true, userEdited: false`，确保未勾完成不计实绩、也不把未练组伪装成手填实际成绩）。
     - 服务端写入成功（或写入目标记录）后在只读操作记录中可记录「套用到后续 N 组」（或仅在服务端同步成功后按现行 `SessionBucket` 守卫记录，防止伪造服务端日志）。
   - **Web 教练端同步**：在 `web-coach/components/workout-recorder.tsx` 的每个未结课动作组行提供「套用后续」轻量按钮（仅 `j + 1 < row.length` 且存在未完成后续组时可点），使用完全一致的重量 + 次数/时长延续逻辑与防假成绩标记。

3. **顺手收口 V2.11 阶段 3 的 2 条非阻塞 P2**：
   - `miniprogram/pages/progress/index.wxss`：`.stage-delta.good` 文字色由 `var(--data-emerald)` 改为 `var(--data-emerald-text)`，提升浅色 21rpx 小字对比度；
   - `miniprogram/pages/coach/sync-store.ts`：`bucket.state.plan?.items[i].name` 改为 `bucket.state.plan?.items[i]?.name ?? ''`。

---

### Part B：Web 教练端（`web-coach/`）V2.11 完整视觉与体验对齐（选项 B）

1. **全域 3 档浅深 + 5 色强调色切换**（`web-coach/index.html`、`web-coach/theme.css`、`web-coach/app.tsx`、`web-coach/style.css`、`web-coach/components/health-charts.tsx`、`web-coach/components/training-report-modal.tsx`）：
   - 本地持久化键：沿用 `studio_theme`（`system | light | dark`），新增 `studio_accent`（`emerald | cyan | indigo | amber | coral`，默认 `emerald`），异常或非法值静默回退默认；
   - `index.html` 首屏内联脚本同步设置 `root.dataset.mode`、`root.dataset.theme` 与 `root.dataset.accent`，避免首屏闪烁；
   - `web-coach/theme.css` 定义 5 套浅/深强调色 Token（`--accent`、`--accent-tint`、`--accent-cta-from`、`--accent-cta-to`、`--accent-ink`、`--accent-text`，并与 `--accent-ring`、`--success` / `--action` 协同），**独立锁定 `--danger` 与 `--danger-bg` 临床警示红永不随强调色变化**；
   - `web-coach/app.tsx` 顶栏 `ThemeSwitch` 扩展为 3 档浅深分段 + 5 色圆点切换器（支持键盘与 `aria-pressed` 无障碍）；
   - `TrainingReportModal` 的 HTML 预览与 Canvas/PDF 导出读取当前强调色（同时保留既有浅/深纸面独立选择权，不影响导出稳定度与教练手记逻辑）。

2. **教练总览「今日主焦点卡」**（`web-coach/components/coach-overview.tsx` 及 `app.tsx` 联动）：
   - 在 `CoachOverview` 顶部呈现紧凑「今日主焦点卡」（背景带轻主题色柔光渐变）：
     - 展示所选日期（今日/指定日）的课次/预约进展（已完成 / 待练 / 未排课或当日完成率）、右侧嵌入 `ActivityRingSvg` 微环（支持 60 刻度）；
     - 提供具名快捷直达胶囊（优先展示当日待练/在练学员，点击调用 `onSelectStudent(student.id, today, { focusInspector: true })` 直接定位到该学员执行区，绝不静默新建临场单；空态/加载/错误态清晰降级）。

3. **阶段小结与 3D 雕塑双面肌群视觉升级**（`web-coach/components/health-charts.tsx`、`web-coach/components/student-analytics-panel.tsx`、`web-coach/components/training-report-modal.tsx`、`server/server-core.mjs`、`Dockerfile`）：
   - **静态素材复用与 Docker 同步**：
     - 将已离线压缩、去色的 2 张 JPG 资产（`miniprogram/assets/hero-atmosphere.jpg` 35 KB、`miniprogram/assets/muscle-sculpture-dual.jpg` 34 KB）复制到 `web-coach/`；
     - 在 `server/server-core.mjs` 的 `STATIC_FILES` 注册 `/hero-atmosphere.jpg` 与 `/muscle-sculpture-dual.jpg`（`image/jpeg`）；
     - 同步更新 `Dockerfile` 第 18 行 `COPY` 清单包含这 2 个 JPG，确保容器与 `tests/verify-pg-dockerfile.mjs` 一致。
   - **60 刻度双同心环（`ActivityRingSvg`）**：
     - 新增可选 `dualTicks?: boolean`、`centerValue?: string`、`centerLabel?: string`、`onCenterClick?: () => void`（默认完全向后兼容既有调用），外环出勤率、内环计划组完成率（`innerPercent == null` 优雅隐藏内环）。
   - **3D 雕塑双面肌群高亮（`StudentAnalyticsPanel` -> `MuscleComparisonCard`）**：
     - 在「训练部位分布（本期 vs 上期）」卡片中融入 4:3 固定比例 3D 哑光雕塑双面人体底图（`/muscle-sculpture-dual.jpg`，`#161A20` 局部暗室圆角框 + 纯 CSS `padding-top: 75%` + 百分比坐标热区，零 `<svg>` 覆盖、零 `filter`/`mix-blend-mode` 依赖）；
     - 支持点击 4 组热区或快捷按钮（`臀腿` / `背` / `胸肩` / `核心`）联动高亮并展示该部位动作明细，同时完整保留原有 6 大肌群（含「手臂」独立行）双轨对比条、推拉比/上下肢比/核心占比胶囊与展开明细能力。
   - **阶段报告弹窗视觉升级（`TrainingReportModal`）**：
     - 在编辑级阶段报告预览区顶部加入低饱和封面氛围头图（`/hero-atmosphere.jpg`）+ 60 刻度双同心环（外环 `adherencePct`，内环 `plannedSets > 0 ? Math.round(setCompletionPct) : null`）+ 基于后端已上线 `report.trainedDays` 的 UTC 实心圆打卡日历（按 `startDay..endDay` 展示最近最多 28 天或区间内日期，无本地时区偏移）；
     - 完整保留教练手记置顶留空隐藏、Before→Now 动作与实测对比、可选肌群条、浅/深纸面切换与高清 PNG/PDF 导出（PDF/PNG 导出不依赖跨域外链，如嵌入本地图片失败需静默降级纯色背景不阻塞导出）。

4. **现场代记只读「本次打开期间的操作记录」**（`web-coach/components/workout-recorder.tsx`）：
   - 在内存态记录当前会话桶（以 `studentId + day + planId + planInstanceId + reopenToken` 为身份键）下**服务端已确认成功**的真实结构/关键操作（`替换动作`、`加组`、`删组`、`临场新增`、`重开修改`、`撤销勾选`、`套用到后续组` 等时间戳 `HH:MM:SS` + 简述）；
   - 切换学员/日期/场馆、计划实例变化、放弃重开或组件卸载时立即清空；
   - 底部可折叠只读展示，明确注明「本次打开期间的操作记录，仅在本机显示」（不落库、不引入任何双向回复或聊天能力）。

---

## 2. 接口、双库与风险边界预查

1. **零数据库 Schema 变更**：后端 `server/synthesis.mjs` 已在 V2.11 为教练端 `computeTrainingSynthesis` 返回 `trainedDays: string[]` 与 `overview.setCompletionPct`（1 位小数），Web 教练端直接消费即可，无需改 SQLite/PostgreSQL 表结构或新增业务 API。
2. **仅扩展静态文件白名单**：`server/server-core.mjs` 的 `STATIC_FILES` 新增 `/hero-atmosphere.jpg` 与 `/muscle-sculpture-dual.jpg`，必须同步更新 `Dockerfile` 第 18 行 `COPY` 清单，否则云端 Docker 容器会 500/404。
3. **跨学员/跨场馆切换隔离风险**：Web 端 `WorkoutRecorder`、`CoachOverview`、`StudentAnalyticsPanel`、`TrainingReportModal` 切换学员、日期、场馆或注销时，操作记录与弹窗预览状态不得串档残留。
4. **Canvas/PDF 导出可靠性风险**：`TrainingReportModal` 若将本地头图绘制到导出 Canvas，必须确保图片解码失败时优雅降级为纯色渐变，且不污染 Canvas 导致 `toDataURL` 报错。
5. **小程序套用后续组并发与防假成绩风险**：`applyToRemaining` 同时复制 `weight` + `reps` 时，如何与 V2.10 `applyActual`、`prefilled`/`userEdited`、结课前未完成提示、自重动作 `weight === null` 及手动编辑某后续组后再点套用的边界兼容，必须在审校中彻底敲定。
6. **小程序专注卡紧凑布局回归风险**：缩小字号与步进器后需验证 360px / 375px / 390px 宽度不折行、不溢出、触控仍顺手，并核验 `wcc.exe` / `wcsc.exe` 与全部既有测试（含 `verify-m2-coach-ui.mjs`、`verify-v210-floor-reopen.mjs`、`verify-v211-mp-theme-focus.mjs`）。

---

## 3. 多模型分工与验收门禁（思考强度 ≤ High）

| 阶段 | 负责模型 | 职责 |
| :--- | :--- | :--- |
| **前置对抗审校（强制）** | **Codex `gpt-6.3-astra`（High）** | 只读对抗审校本方案总览，深挖边界漏洞、同步竞态、双端一致性、Docker 静态资源、V2.10 防假成绩不变量与更简方案 |
| **阶段 1：小程序 + Web 端实现与回归** | **Codex `gpt-6.3-astra`（High）** | 吸收审校修订后落地 Part A（小程序）与 Part B（Web 端 + `STATIC_FILES` + `Dockerfile`），新增 `tests/verify-v212-web-mp-sync.mjs` 并确保全量门禁通过 |
| **阶段 2：异构独立交叉审查与实测** | **Antigravity（Gemini）** 或 **WorkBuddy DeepSeek** | 与开发模型严格异构（异构限制适用于本阶段独立交叉审查；前置审校仍遵循 `AGENTS.md` 规定由 Codex 执行），逐项核查源码、复跑 `typecheck / build / verify:all`（含 SQLite + PGlite + `wcc/wcsc` + Playwright Web 实测），验收通过后由用户确认再发布 |

---

## 4. 前置审校修订记录（Codex `gpt-6.3-astra` High · 全部吸收过审）

以下 6 项 P0、6 项 P1 及 5 项 P2 审校意见已全部采纳为本任务单强制实施基线：

### P0 修订（强制执行）
1. **P0-1 套用后续组默认保护手填实绩**：
   - 双端（小程序 `applyToRemaining` + Web `WorkoutRecorder`）统一使用单次整行不可变更新与单次防抖保存，规则严格如下：
     - 当前组仅含预填参考值：允许套用，目标组仍为参考态，不改动来源组；
     - 当前组只有重量：仅复制重量及单位，保留目标组次数；只有次数/秒数：仅复制次数/秒数，保留目标组重量及单位；两者皆有：同步复制；数值 `0` 按有效数值处理（严禁真假值判断）；两者均为空：提示并退出，不创建保存任务；
     - 后续组已完成（`done: true`）：完整跳过；
     - 后续组已手填但未完成（`userEdited: true && !done`）：**默认整组跳过**，不静默覆盖也不降级为参考态，并在提示中写明跳过数量（保护 V2.10 结课裁剪与手填自动勾选不变量）；
     - 后续组为空或纯参考态：复制有效字段，设置 `done: false, prefilled: true, userEdited: false`（不复制 RPE、不跨动作、不改处方 `setTargets`；小程序仅在实际复制重量时更新 `weightTexts`）；
     - 若无任何有效变化：不增加编辑序号、不触发保存、不记操作日志。
2. **P0-2 Web 操作记录上移至 `DayEditor` 并支持本机连续结构操作迁移**：
   - 将 `web-coach/components/day-editor.tsx` 纳入改动范围，由 `DayEditor` 持有内存操作记录、会话上下文与本次打开的递增世代号，`WorkoutRecorder` 负责上报已确认事件与展示（同时把 `WorkoutRecorder` 的 React key 扩展至完整计划身份，覆盖 `planId + planInstanceId + reopened + reopenToken`）；
   - 完整身份键：`gymId + userId + studentId + day + planId + planInstanceId + reopened + reopenToken`；
   - 本机发起且返回成功的结构操作（如连续加组 3 次、替换动作、删组、临场新增）允许将操作日志连续迁移到服务端返回的新计划身份（连续加组 3 次显示 3 条）；外部重发、他端修改、非预期计划切换、切学员/切日/切馆、放弃重开或注销立即清空。
3. **P0-3 防抖保存与异步回执防伪日志（双端一致）**：
   - 待确认操作事件与编辑序号、冻结快照、动作身份及目标组绑定，仅在对应保存响应成功、会话身份仍有效且回执中该变化仍成立（防范 `server/workout.mjs` 同内容原样返回）后一次性消费；
   - 409 / 403 / 断网 / 保存失败 / 轮询收到他端变化 / 放弃本地采用远端 / 切换学员或重新打开（新 `reopenToken`）均清除或丢弃待确认事件，绝不记伪日志；组件卸载触发最终 flush 时仅允许原上下文完成保存，禁止回写已失效界面。
4. **P0-4 Web 现有保存与刷新路径补强身份守卫**：
   - 补强 `WorkoutRecorder` 的 `receive()`（校验完整计划实例与重开令牌）、轮询依赖（纳入 `planInstanceId` 与 `reopenToken`）、`reload()`（采用远端时丢弃旧待确认事件）、`runStructural()`（`await flush()` 后再次校验上下文）、重开/放弃重开/结课多阶段异步守卫；
   - 补强 `DayEditor` 异步 `session.install(await load())` 的刷新序号防旧响应覆写；切馆与注销前协调待保存操作，避免卸载后向已切身份的接口提交。
5. **P0-5 `TrainingReportModal` 防跨学员错导 + 新增独立 `paperMode`**：
   - 周期列表与阶段报告请求均绑定 `gymId + userId + studentId + range + cycleId + openGen`（覆盖 `catch` 与 `finally`）；切换学员、关闭、重开立即清空旧报告并使在途请求失效；报告与当前条件不匹配禁止导出；迟到响应不得覆盖当前手记；
   - 明确**新增**独立 `paperMode: 'light' | 'dark'` 纸面选择器，将其纳入 HTML 预览与 Canvas/PDF 导出的共同渲染参数。
6. **P0-6 总览主焦点卡使用真实训练进展口径**：
   - 复用现有 `coach/overview?day=...` 真实数据，文案与口径严格为：**「今日训练进展 · 已完成 X 人 · 待练 Y 人 · 草稿 Z 人 · 当日训练完成率 = completedToday / (completedToday + pendingToday)」**（分母为 0 显示 `—` 并提示当日暂无待执行计划，草稿与休息不入分母），绝不使用无数据依据的「预约完成率」或「在练人数」。

### P1 / P2 修订（强制执行）
- **P1-1 小程序 320px 窄屏精确尺寸预算**：4 个步进按钮宽度下限 `44px`、高度下限 `40px`（常规屏优先 `44px`），输入框 `flex: 1 1 0; min-width: 80px; padding: 2–4px`（窄屏字号 `16–18px`、常规屏 `18–20px`），间距 320px `3px` / 其余 `4px`，卡片左右内边距 `16–20rpx`；在专注区显式覆盖 `app.wxss` 全局 `min-height: 86rpx / min-width: 84rpx / input width: 100%`；实测 `102.5`、`1999.9`、`1999.99 lb`、`3600 秒` 与斜体预填；普通训练默认态同屏显示，复杂态（超级组/休息计时/长动作名）允许自然滚动。
- **P1-2 Web 强调色、成功色、危险色彻底分离**：`--action` / `--tint` / `--accent-ring` 映射至当前 5 色强调色；`--success` / `--success-bg` 保持独立完成语义（完成组与复选框不随珊瑚色变色）；`--accent-volume` 脱离原危险红改用独立非红数据色；`--danger` / `--danger-bg` 浅深独立锁定；`--warning` 保持警告语义；保护 `tests/verify-m3-miniprogram.mjs` 锁定的 Web 基础背景与墨色 Token；统一扩展 `studio_theme` 机制新增 `studio_accent`；清理 `style.css` 报告硬编码色及 `MUSCLE_SWATCHES`；验证琥珀橙与活力玫红浅色对比度。
- **P1-3 双环与阶段日历口径及动效兼容**：日历窗口固定 `windowStart = max(report.startDay, shiftDate(report.endDay, -27))` 至 `report.endDay`（最多 28 个自然日，超 28 天标注「最近 28 天打卡」）；外环标注「课次目标达成率」；`ActivityRingSvg` 扩展 `innerPercent?: number | null`，自定义 `centerValue` 时不绑定原百分比动画 `counter` ref 防覆盖，中心点击采用原生按钮覆盖支持键盘操作。
- **P1-4 PNG/PDF 导出同构与防污染降级**：头图仅用本站静态资源提前预加载解码，未就绪同步绘制渐变不等待网络；导出如遇 Canvas 污染则重建干净 Canvas 跳过图片绘制；双环与日历等事实信息同步绘制到导出 Canvas，动态高度与 PDF 等比缩放覆盖最长手记/4 测评/4 主项/肌群条。
- **P1-5 静态资源与 Docker/Launcher 联动**：修正测试文件名为 `tests/verify-m1-pg-dockerfile.mjs`，将 2 张 JPG 同步登记至 `server/server-core.mjs:42`、`Dockerfile:18`、`tests/verify-m1-pg-dockerfile.mjs`（runtime 清单 + GET 200 / MIME / 二进制内容 / ETag 验证）、`launcher/launch.mjs` 存在性检查，并在 `tests/verify-all.mjs` 注册 `v212-web-mp-sync` 形成 21 套回归。
- **P1-6 今日主焦点卡显式 `focusRecorder` 导航**：`app.tsx` / `day-editor.tsx` 新增 `focusRecorder` 一次展开并定位执行区意图（保持总览固定 `today`，切换日期期间禁用旧卡片跳转，绝不自动建临场单）。
- **P2 细节收口**：Web 肌群热区复用小程序 `胸肩` 聚合同时保留胸/肩/手臂独立行与空态提示；收口 V2.11 阶段 3 的 2 条 P2（`.stage-delta.good` 用 `var(--data-emerald-text)`、`sync-store.ts` `((bucket.state.plan?.items[i]?.name) ?? '')`）；更新 `verify-v211-mp-theme-focus.mjs` 旧 48px 断言并补强 `verify-v27-coach-sync.mjs` 与新增 `verify-v212-web-mp-sync.mjs`（含双端延迟响应、失败重试、A→B→A、连续结构操作、跨学员乱序、图片缺失导出、10 套浅深强调色组合）。

---

## 5. 分阶段实施拆解

- **阶段 1A（Codex `gpt-6.3-astra` High）**：Part A 全部小程序改动（专注带练区紧凑一屏布局 + 双端一致规则的 `applyToRemaining` 重量/次数延续与防伪日志 + 2 条 V2.11 P2）+ 2 张静态 JPG 入 `web-coach/` 与 `server/server-core.mjs` / `Dockerfile` / `launcher/launch.mjs` / `tests/verify-m1-pg-dockerfile.mjs` 联动 + Web 全域 3 档浅深 × 5 色强调色底座（`web-coach/index.html`、`theme.css`、`app.tsx`、`style.css`、`workout.css`）+ 更新 `verify-v27-coach-sync.mjs`、`verify-v211-mp-theme-focus.mjs`。
- **阶段 1B（Codex `gpt-6.3-astra` High）**：Web 核心业务组件升级（`CoachOverview` 今日训练进展主焦点卡 + `app.tsx`/`DayEditor` `focusRecorder` 跳转、`ActivityRingSvg` 60 刻度双环、`StudentAnalyticsPanel` 3D 雕塑肌群高亮、`TrainingReportModal` 封面/双环/UTC 日历/独立 `paperMode`/跨学员防串档/防污染导出、`DayEditor` + `WorkoutRecorder` 身份守卫补强 + 重量/次数套用后续组 + 本机连续操作记录）+ 新增并登记 `tests/verify-v212-web-mp-sync.mjs` 跑通全部 **21/21** 套件。
- **阶段 2（异构独立交叉审查 · Antigravity / Gemini 或 DeepSeek）**：只读逐项审查全部 P0/P1、独立复跑 `typecheck / build / verify:all`（21/21）与无头 Chrome Web 实测。

## 阶段 1A 交接记录（2026-12-30 · Codex）

### 本阶段改动

- `miniprogram/pages/coach/index.{wxml,wxss,ts}` 收紧学员栏、动作切换、组次条、目标框与完成按钮。两排步进器各保持单行，四个按钮最小 44 × 44 px，输入框最小 80 px。套用入口复用负重或次数／时长标题行。
- `miniprogram/pages/coach/sync-store.ts` 与教练页按一次编辑提交整行动作。只复制非空重量及其单位、次数或秒数，保留 0。跳过已完成和手填未完成组，并提示手填跳过数量。目标仍为未完成参考，不改处方和 RPE。相同参考值重复套用或来源为空时不保存。
- 套用与逐组撤销的待确认事件只存在当前桶内存中。保存时核对编辑序号、动作、目标组、冻结行、会话身份、回执版本与前后差异。失败、冲突、远端变更、切换或失效时丢弃待确认事件，重试不会补写旧事件。撤销描述已补动作名称空值保护。`miniprogram/pages/progress/index.wxss` 改用高对比度的增量文字色。
- 复制 `hero-atmosphere.jpg` 和 `muscle-sculpture-dual.jpg` 到 `web-coach/`。同步更新 `server/server-core.mjs`、`Dockerfile`、`launcher/launch.mjs` 与 `tests/verify-m1-pg-dockerfile.mjs`。无数据库、业务 API 或共享类型变更。
- `web-coach/index.html`、`app.tsx`、`theme.css`、`style.css`、`workout.css` 扩展外观偏好、首屏解析与键盘可用的强调色圆点，报告预览 CSS 改用主题变量。完成组与复选框使用独立成功色，容量使用独立靛色。

### 验证与边界

- Node 24.20.0 下 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0。20/20 套通过，含 SQLite、PGlite、Web 教练端、原生小程序与 PG/Dockerfile 校验。`wcc.exe`、`wcsc.exe` 均编译 7 页及 4 个组件，退出 0。
- `tests/verify-v27-coach-sync.mjs` 覆盖空值、0、重量与次数、秒数、手填及完成保护、重复套用、在途编辑、无变化回执、403、409、断网重试、轮询、A→B→A 与重开失效。`tests/verify-v211-mp-theme-focus.mjs` 更新尺寸及入口断言并保留日志隔离、禁用样式和类型文件字节一致性检查。静态图 GET 200、JPEG MIME、原图字节、ETag 及条件请求 304 均通过。
- 补充无头 Chrome 检查通过。五色分别在浅深模式用 Enter / Space 切换，验证系统跟随、非法偏好回退、刷新持久化和语义色独立。浅色卡片上的琥珀橙、活力玫红文字对比度分别为 7.09 和 6.97。
- 用实际 WXSS 按视口宽度换算 rpx，在 Chrome 模拟普通带练结构，320 / 321 / 360 / 375 / 390 px 下测试 102.5、1999.9、1999.99 lb、3600 秒及斜体预填，未见步进器换行、数字裁切或横向溢出。375 × 667 与 390 × 844 下完成按钮在首屏。尚未做微信真机验收，原生输入、软键盘、长动作名和复杂带练状态仍需复核。

### 阶段 1B 衔接

- 根节点 `data-mode` 为 `system | light | dark`，`data-theme` 为解析后的 `light | dark`，`data-accent` 为 `emerald | cyan | indigo | amber | coral`。偏好键为 `studio_theme` 和 `studio_accent`，默认跟随系统及翠绿。手动切换沿用根节点 `studio-theme` 事件，系统变化更新 `data-theme`。
- 主题变量为 `--accent`、`--accent-tint`、`--accent-cta-from`、`--accent-cta-to`、`--accent-ink`、`--accent-text`。`--action` 用文字色，`--tint` 用浅底色，`--accent-ring` 用主色。完成、危险、警告和容量继续使用独立语义变量。
- 头图与肌群图可直接从同源 `/hero-atmosphere.jpg`、`/muscle-sculpture-dual.jpg` 加载。报告预览目前跟随工作台，1B 需统一独立纸面、Canvas/PDF 与 `MUSCLE_SWATCHES`。Web 业务组件、后续组套用、会话守卫、操作记录及第 21 套回归按第 5 章留给 1B。

## 阶段 1B 交接记录（2026-12-30 · Codex）

### 本阶段改动

- Web 总览从当日接口读取完成、待练和草稿人数，完成率分母只含已完成与待练。无计划显示「—」，切日不显示旧卡。具名入口优先待练学员，`focusRecorder` 只展开并定位当日执行区一次，不触发建单。
- `ActivityRingSvg` 增加可选 60 刻度、内环空值、自定义中心文字与原生按钮。肌群卡采用 4:3 双面雕塑和百分比热区，胸肩汇总与胸、肩、手臂独立行并存，保留本期／上期、指标切换、比例与动作明细。
- 报告按场馆、账号、学员、区间、周期和打开世代隔离，失配时禁止导出，迟到回执不会覆盖手记。纸面默认浅色，可独立切深色。预览及 PNG、PDF 共用纸面颜色、强调色、双环、UTC 最近最多 28 个自然日的打卡数据。头图只在同源解码完成后绘制，缺图用渐变，画布污染时重新绘制无图版本。手记按实测行数增高，PDF 等比放入单页 A4。
- `DayEditor` 依据完整会话身份、世代和版本持有本机日志。结构操作核对回执与最新计划后迁移，普通排课换动作仅返回版本号，额外核对替换位置、名称和进度。防抖套用、撤销按冻结行、动作、目标组、前后值和版本确认。重复套用不保存，0 有效，手填与已完成组均跳过。冲突、失败、远端变更、切换及放弃重开不沿用旧日志。
- `draft-session.tsx` 原位接收已保存的进度，保留未提交的排课编辑。顶栏与 `admin-panel.tsx` 的切馆入口、注销共用保存检查，覆盖刚卸载的执行区和待保存草稿。未新增接口、数据库结构或共享类型。

### 验证与边界

- 最终复跑于 2026-12-31 凌晨完成。Node 24.20.0 下 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0，21/21 通过。包含 SQLite、PGlite、PG/Dockerfile、Web 教练端、小程序、V2.10 重开及 V2.11 主题与专注回归。`wcc.exe`、`wcsc.exe` 各编译 7 页和 4 个组件并退出 0。共享类型文件 SHA-256 一致。
- 新增并登记 `tests/verify-v212-web-mp-sync.mjs`。无头浏览器覆盖浅深 × 五色与语义色隔离、总览空态与跳转、肌群热区和手臂明细、报告与周期列表乱序、切学员和关闭重开、手记保护、独立纸面、UTC 窗口、缺图和污染降级、500 字手记及 4 测评／4 主项／肌群条的 PNG、PDF 下载。执行区覆盖 0 值、计时、手填和完成保护、无变化、同内容回执、在途手填、409 重试、A→B→A、连续加组三次、删组、同日换实例、重开放弃及注销等待保存。
- 使用隔离目录及合成数据。污染、同日更换实例和部分乱序由浏览器拦截模拟。单页 PDF 的长报告会等比缩小，打印可读性留给阶段 2 复核。本阶段未做异构独立审查、微信真机验收或发布。

---

## 阶段 2 异构独立交叉审查记录（2026-12-31 · WorkBuddy 国际版 DeepSeek）

### 审查结论：**PASS WITH P2 NOTES（零 P0 / 零 P1 阻塞项）**

> 阶段 1A/1B 由 Codex（`gpt-6.3-astra`）开发，阶段 2 由异构模型 WorkBuddy 国际版 DeepSeek（`deepseek-v4.1-flash` High）只读逐项审校源码并独立复跑全部门禁。

### 自动化门禁实测
- `npm.cmd run typecheck`：退出 0（Web + 小程序 TypeScript 零报错）
- `npm.cmd run build`：退出 0（`web-coach/dist/app.js` 1.4mb）
- `npm.cmd run verify:all`：退出 0，**21/21 全套通过**（SQLite + PGlite + PG/Dockerfile + Web 教练端 + 小程序 + V2.10/V2.11/V2.12，含 `wcc.exe` / `wcsc.exe` 编译 7 页 + 4 组件退出 0）
- 静态与隔离核验：`shared/types.ts` 与 `miniprogram/utils/types.ts` SHA-256 逐字节一致；`miniprogram/` 禁用样式（`filter:` / `mix-blend-mode` / `aspect-ratio` / `<svg`）0 命中；`web-coach/` 与 `miniprogram/assets/` 两张 JPG 字节一致；`data/studio.sqlite` 零修改。
- 已清理审查指出的 3 个历史残留目录（`.tmp-verify-all-nRsBiA/`、`.tmp-verify-ui-inspect/`、`.tmp-verify-v210-preview/`）。

### 非阻塞 P2 观察项（留档供后续按需微调）
1. 平台管理抽屉停用当前活跃场馆时直接 `location.reload()`，未先协调待保存记录（`web-coach/components/admin-panel.tsx:98`）。
2. 小程序异常同版本回执（`saved.rev === frozenRev`）时已丢弃待确认日志，但未以 `saved.setLogs` 回写本地行（`miniprogram/pages/coach/sync-store.ts:458`）。
3. 小程序套用后续组提示仅报手填跳过数，可按需与 Web 端统一为同时报已完成与手填跳过数（`miniprogram/pages/coach/index.ts:2121`）。
4. 专注区次级紧凑控件（`.focus-arrow` 64rpx、`.set-chip` 64rpx、「套用到后续组」56rpx）与单页 A4 PDF 在极端大量换行手记下的打印字号，留待真机与实际打印复核。
