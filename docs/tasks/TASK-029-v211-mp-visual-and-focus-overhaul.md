# TASK-029：V2.11 小程序双端视觉重塑、自由浅深五色主题与沉浸带练升级

> **状态**：已完成开发与异构交叉验收（20/20 全绿，待人工微信真机/预览包核验与确认推送上线）  
> **来源**：`docs/prototypes/v211-style-sim/` 三轮模拟与 `/grill-me` 拍板共识 + 整合工作区 `20:45` 未提交的 6 个小程序优化文件  
> **隔离与红线**：严禁修改 `data/studio.sqlite`；严禁引入双向聊天/私信或 AI 依赖；保持 SQLite 与 PostgreSQL 双库一致；遵守 V2.9 `/api/mp/synthesis` 隐私白名单（绝不泄露 `coachNote` / `cycle.note` / `assessment.note`）；全链路思考强度 ≤ High。

---

## 1. 背景与目标

基于 Brixton 拍板的 1:1 微信小程序预览方案（[miniprogram-preview.html](../prototypes/v211-style-sim/miniprogram-preview.html)），在不破坏 V2.10 任何训练不变量与同步封口的前提下，正式落地以下 4 项高价值能力，并合并工作区 `20:45` 既有的 6 个小程序体验优化文件：

1. **全域自由外观切换（深浅 3 档 + 5 色强调色）**：教练与学员均可随时自由切换 `跟随系统 / 浅色 / 深色` 与 `翠绿 / 青蓝 / 靛紫 / 琥珀橙 / 活力玫红`（独立警示红永不改变），本地持久化记忆，并同步驱动页内 CSS 变量、微信原生导航栏、TabBar 以及 Canvas 2D 图表/战报长图。
2. **学员端 `pages/progress/index` 封面级阶段小结（P0）**：融入 2 张经压缩的通用离线视觉素材（暗调封面氛围图 + 3D 哑光雕塑双面肌群底图），落地 Canvas 2D 双同心 60 刻度环（出勤率 + 组次完成率，点环可切容量）、基于真实训练日的实心圆打卡日历、可点击 3D 雕塑肌群高亮（绑定真实 `summary.muscles` 数据）与支持当前主题色的战报长图导出。
3. **教练端 `pages/coach/index` 预约焦点与沉浸带练升级**：整合 `20:45` 既有优化，预约课程页新增「今日主焦点卡」（当日预约数 + 微环 + 一键继续在练/快速开练），沉浸带练专注模式新增顶部 1 键 `☾/☀` 浅深快切、更大主数字与步进热区、动作间水平滑切（防误触阈值）与只读本节变更留痕。
4. **最小后端增量（零 Schema 变更）**：仅扩展 `GET /api/mp/synthesis` 现有安全白名单，补充 `overview.setCompletionPct` 与 `trainedDays: string[]`，严格零隐私泄露、零建表迁移。

---

## 2. 架构与接口设计

### 2.1 后端增量（零 Schema 变更、双库天然一致）
- **改动文件**：`server/bookings.mjs`、`server/synthesis.mjs`（仅透出已有计算值）、`miniprogram/utils/types.ts`。
- **`computeTrainingSynthesis` (`server/synthesis.mjs`)**：
  - 保留原有全部返回字段不变，新增 `trainedDays: string[]`（对 `active` sessions 的 `day` 去重升序排序，格式 `YYYY-MM-DD`）。
- **`buildStudentSynthesis` (`server/bookings.mjs`)**：
  - 在既有白名单 `overview` 中新增 `setCompletionPct: raw.overview.setCompletionPct`（0–100 整数，无计划组时返回 `null` 或 `0`——需明确边界：`plannedSets > 0 ? raw.overview.setCompletionPct : null`）；
  - 在顶层新增 `trainedDays: raw.trainedDays ?? []`（空态返回 `[]`）；
  - **绝对不新增** `coachNote`、`cycle`、`cycle.note`、`assessment.note` 等字段，保持 `tests/verify-v29-bookings-stats.mjs` 安全断言 100% 通过。
- **双数据库与部署一致性**：`server/bookings.mjs` 与 `server/synthesis.mjs` 为 SQLite 与 PostgreSQL 共用纯逻辑模块，不改 `schema.mjs`、`db-sqlite.mjs`、`db-postgres.mjs` 与 `Dockerfile` 文件清单（仍执行 SQLite + PGlite 全量回归核验）。

### 2.2 小程序全域外观与 5 色主题引擎
- **新增模块**：`miniprogram/utils/theme.ts`（同时在 `miniprogram/typings/wx.d.ts` 补齐 `setNavigationBarColor` / `setTabBarStyle` 可选声明）。
- **数据结构**（存储键 `bodywork_appearance_v1`）：
  ```ts
  export type ThemeMode = 'system' | 'light' | 'dark';
  export type AccentKey = 'emerald' | 'cyan' | 'indigo' | 'amber' | 'coral';
  export interface AppearancePref {
    mode: ThemeMode;
    accent: AccentKey;
  }
  ```
- **核心能力**：
  - `getAppearancePref()` / `setAppearancePref(patch)`：读写本地持久化偏好，异常静默回退默认 `{ mode: 'system', accent: 'emerald' }`，并通知已注册页面/Canvas 订阅者；
  - `resolveEffectiveTheme(pref)`：当 `mode === 'system'` 读取 `wx.getAppBaseInfo?.().theme === 'dark' ? 'dark' : 'light'`，否则直接返回 `mode`；
  - `themeClassFor(pref)`：返回 `theme-${effective} accent-${pref.accent}`，挂在每个页面根 `<view class="screen {{themeClass}}">`；
  - `applyPageChrome(pref, isTabPage)`：
    - 调用 `wx.setNavigationBarColor` 设置顶部导航栏背景（浅 `#F2F2F7` / 深 `#0D0F12`）与文字色（`#000000` / `#ffffff`，微信规范要求小写 6 位十六进制）；
    - 仅当 `isTabPage === true`（`pages/progress/index`、`pages/profile/index`）调用 `wx.setTabBarStyle` 同步底栏背景、未选中字色与当前 5 色强调色；
  - **Canvas 2D 联动**：更新 `miniprogram/utils/chart-surface.ts` 与 `miniprogram/utils/canvas-charts.ts`：
    - `attachSurface` 除监听 `wx.onThemeChange` 外，同时订阅 `onAppearanceChange`，每次手动切浅/深或 5 色时立即重绘所有挂载的 Canvas 2D 组件（`activity-ring`、`trend-chart`、`synthesis-poster`）；
    - 调色板统一从当前 `accent` 派生主强调色（警示红仍独立固定 `#DC2626 / #F87171`）。
- **WXSS 规则（`miniprogram/app.wxss`）**：
  - 在原有 `page` 默认浅色与 `@media (prefers-color-scheme: dark)` 基础上，定义 `.screen.theme-light` 与 `.screen.theme-dark` 显式覆盖全部中性 Token（确保用户手机开深色但手动选浅色，或开浅色但手动选深色时 100% 生效，不被媒体查询盖掉！同时设置 `.screen` 的 `min-height: 100vh; background: var(--bg-canvas); color: var(--text-primary);`）；
  - 定义 `.accent-emerald / .accent-cyan / .accent-indigo / .accent-amber / .accent-coral` 5 套浅/深强调色变量（`--accent`、`--accent-tint`、`--accent-cta-from`、`--accent-cta-to`、`--accent-ink`），独立锁定 `--alert-danger` 与 `--tint-danger`。
- **入口页面**：
  - `pages/profile/index`（「我的」）：新增简洁「外观与主题色」卡片（3 档深浅分段 + 5 色圆点切换）；
  - `pages/coach/index` 的 `manage` Tab：同款「外观与主题色」卡片；`in-session` 沉浸带练顶部新增 1 键 `☾ / ☀` 快切按钮（点击在浅/深间切换并保存，长按或在设置页可切回「跟随系统」）。

### 2.3 小程序静态素材压缩与包体预算
- 从已通过视觉过目的 `docs/prototypes/v211-style-sim/assets/` 压缩生成 2 张轻量 JPG 放入 `miniprogram/assets/`（通过本机脚本调整尺寸与画质至每张 ≤ 65 KB，保证主包总增量 ≤ 130 KB，整个 `miniprogram/` 目录保持 < 720 KB，远低于微信 2MB 主包上限）：
  - `miniprogram/assets/hero-atmosphere.jpg`（宽 ~800px，≤ 55 KB）
  - `miniprogram/assets/muscle-sculpture-dual.jpg`（宽 ~760px，≤ 65 KB）
- 不引入任何外链图片或深蹲示范图。

### 2.4 学员端 `pages/progress/index`（P0 升级）
1. **顶部封面级阶段小结 Hero 卡**：
   - 底层加载 `/assets/hero-atmosphere.jpg`（深色模式完整呈现哑光杠铃折光 + 主题色柔光遮罩；浅色模式压低透明度作极轻质感底纹，确保白色卡面与深字对比度 ≥ 10:1）；
   - 保留现有 `本周 / 本月 / 本季 / 全部` 4 档区间滑块，区间切换联动阶段小结、打卡日历、双环与 3D 肌群数据；
   - **双同心 60 刻度环**：扩展 `components/activity-ring`（支持可选 `dualTicks`、`accentColor`、`innerPct` 属性，默认向后兼容教练总览页原有调用！），外环出勤率 `adherencePct`、内环计划组次完成率 `setCompletionPct`（无计划组时内环优雅隐藏或展示单环 + 60 刻度），点击圆环在「出勤率 %」与「累计负荷 kg/t」间切换中心主数字。
2. **实心圆打卡日历**：
   - 基于 `stageSummary.trainedDays` 展示最近 28/30 天（周视图展示本周 7 天，月视图展示近 28 天 4×7 网格，季/年视图展示近 28 天节律摘要 + 累计活跃天数），已练日以当前主题色实心圆点亮（亮色主题反深炭黑字保对比度）。
3. **3D 雕塑双面人体肌群高亮卡**：
   - 将现有「各肌群训练对比」视觉升级为：顶部 3D 雕塑底图（`/assets/muscle-sculpture-dual.jpg`，`filter: saturate(0.06) contrast(1.06)` 转纯暗灰雕塑，嵌入 `#161A20` 局部暗室圆角框使浅/深模式都清晰立体）+ 上层 4 组精准定位可点击柔光区域（`臀腿` / `背` / `胸肩` / `核心`，点击热区或下方肌群胶囊切换选中，映射真实 `summary.muscles` 6 大肌群数据，其中 `胸肩` 合并展示胸/肩/手臂或在下方列表完整保留全部 6 肌群明细，避免丢数据！）；
   - 保留原有 `组数 / 训练量 / 维持秒数` 指标切换与展开明细能力。
4. **保留 V2.9 与 `20:45` 全部功能**：
   - 保留「预约课程」卡片（含 `20:45` 左色条 `is-completed / is-booked` 与 `tabular-nums`）、主要动作进步、专项实测对照、周出勤、趋势图、个人纪录；
   - 同步为 `synthesis-poster` / 分享战报传递当前主题色与深/浅模式选择。

### 2.5 教练端 `pages/coach/index`（整合 `20:45` + 焦点主卡 + 沉浸手势与留痕）
1. **完整保留并提交 `20:45` 既有 6 文件优化**：
   - 多场馆主标题 picker、身份/当前账号双行排版、教职团队头部自适应、`coachFilterId` 筛选保活、新建学员与预约课程抽屉互斥、`tests/verify-v27-coach-sync.mjs` 新断言。
2. **预约课程首页视觉升级**：
   - 在当日预约卡上方增加紧凑「今日主焦点卡」：展示当日预约总节数（已完成 / 待上）、本周出勤微型指标（来自已加载 overview 或当日完成比例，不额外发重请求），并提供 2 个 1 键直达入口：
     - 主入口：若存在 `pinnedStudents`（本节在练）或当日未完成预约，一键直达对应学员进入带练；
     - 次入口：`+ 临场速记`（进入当前/首位学员或唤起学员速选，零破坏原有「上课」「+ 本节」入口）。
3. **沉浸带练（`in-session` 专注模式）升级**：
   - 顶部增加 1 键 `☾ / ☀` 浅深快切按钮；
   - 强化专注卡主数字字号与 `≥48px` 步进热区（保持 `kg` 1 位小数与 `±0.5` 步进、保持预填参考值斜体/淡色区分防误计完成）；
   - **动作间水平手势切换**：在专注卡标题区支持左右轻滑（`bindtouchstart / bindtouchend`，`|dx| >= 40px && |dx| > Math.abs(dy) * 1.5`）及左右箭头 `‹ / ›` 在**本节已有动作间快速切换**（仅切换 `focus.exercise`，**绝不静默调用换动作或篡改处方**；正式换动作仍走原有显式 `换动作` 弹窗与 `/api/replace-exercise` 协议）；
   - **本节操作留痕（折叠只读）**：在专注区底部提供轻量可折叠「本节操作留痕」（仅记录本会话内存/同步队列真实发生的「替换动作 / 加组 / 删组 / 临场新增 / 重开修改 / 撤销」时间戳与简述，只读留档、不伪造服务端数据）。

---

## 3. 风险点与边界预查

1. **微信小程序 CSS 变量优先级风险**：`page` 在 `@media (prefers-color-scheme: dark)` 下的变量定义与 `.screen.theme-light` 覆写顺序必须清晰（`.screen.theme-light` 必须写在 `@media (prefers-color-scheme: dark)` 之后或提高优先级，否则系统深色时手动切浅色会失效）。
2. **`wx.setTabBarStyle` 非 Tab 页报错风险**：只有在当前栈顶页面确为 `pages/progress/index` 或 `pages/profile/index` 时才调用 `wx.setTabBarStyle`，并统一做 `try/catch + fail` 静默保护；教练页 `pages/coach/index`、登录页、动作详情页严禁调用 `setTabBarStyle`。
3. **微信小程序包体与 `wcc/wcsc` 兼容风险**：`miniprogram/` 内 `WXSS` 不支持部分最新 CSS 语法（如复杂 `@supports (update: fast)` 或嵌套选择器），必须用 `wcc.exe` 与 `wcsc.exe` 实测全 7 页 + 4 组件退出码 0；同时避免在 WXML 使用内联 `<svg>`（微信原生 WXML 不支持 HTML `<svg>` 标签！所有矢量图形必须用纯 WXSS / `image` / Canvas 2D 实现！）。
4. **3D 肌群热区在不同屏幕宽度下的对齐风险**：`muscle-sculpture-dual.jpg` 为固定 `4:3` 比例，容器必须用 `aspect-ratio` 或固定 `padding-top: 75%` 百分比定位盒模型，热区全部用百分比坐标（`left / top / width / height`）定位，确保 320px–430px 手机宽度下热区严丝合缝且零 SVG 依赖！
5. **不破坏 V2.7 / V2.9 / V2.10 既有测试与不变量**：`verify-v27-coach-sync.mjs`、`verify-v29-bookings-stats.mjs`、`verify-v210-floor-reopen.mjs`、`verify-v22-mobile.mjs` 等 19 套套件必须全部继续通过。

---

## 4. 分阶段实施计划与多模型分工（思考强度均 ≤ High）

| 阶段 | 负责模型 | 核心职责 |
| :--- | :--- | :--- |
| **前置审校（强制）** | **Codex `gpt-6.3-astra`（High）** | 对本任务单做对抗性方案审校（查双库/隐私/微信原生 WXML&WXSS 边界/同步竞态/更简替代），逐条修补过审后再开工 |
| **阶段 1：后端 + 主题引擎 + 素材压缩** | **Codex `gpt-6.3-astra`（High）** | 压缩 2 张资产入 `miniprogram/assets/`；完成 `server/synthesis.mjs` + `server/bookings.mjs` 只读白名单扩展；实现 `miniprogram/utils/theme.ts`、`app.wxss` 显式浅深五色 Token、`chart-surface.ts` / `canvas-charts.ts` / `activity-ring` 升级与 `verify-v211` 回归骨架 |
| **阶段 2：小程序双端 UI 与交互落地** | **WorkBuddy `minimax-m4`（Medium）** 或 **Codex `gpt-6.3-astra`（High）** | 落地 `pages/progress/index`（封面 Hero、双环切换、打卡日历、3D 肌群百分比热区）、`pages/profile/index`（外观设置）、`pages/coach/index`（融合 `20:45` 优化、主焦点卡、快切深浅、专注滑切与本节留痕） |
| **阶段 3：全量回归与缺陷审计** | **WorkBuddy 国际版 DeepSeek `deepseek-v4.1-flash`**（额度不足切国内版） | 执行 `typecheck`、`build`、`verify:all`（含 SQLite/PGlite/`wcc.exe`/`wcsc.exe`）与跨模块缺陷审计 |
| **阶段 4：验收与发布准备** | **Antigravity（协调验收）** | 核验全部门禁与真机预览包体积，向 Brixton 汇报并按确认推送上线 |


---

## 5. 前置审校修订记录（Codex `gpt-6.3-astra` High · 全部吸收过审）

以下 5 项 P0、6 项 P1 及 P2 优化已全部采纳为本任务单强制实施基线：

### P0 修订（强制执行）
1. **P0-1 成果页跨馆残留封口**：`pages/progress/index.ts` 请求前冻结 `{ ownerKey, range, endDay }`，响应返回重验归属/区间/截止日；切馆或切账号立即清空旧 `synthesis` / `stageSummary` / `trainedDays` / `muscles` / `records` / 海报状态；`getStudentSynthesis` 失败回退仅允许复用完全一致 `{ ownerKey, range, endDay }` 的数据，否则展示独立错误态。
2. **P0-2 双口径区间显式标注与统一截止日**：保留 V2.9 既有统计口径（不改历史算法），Hero 与打卡日历显式标注「近 7 / 30 / 90 / 365 天」（`year` 绝不标「全部」），肌群与趋势保持自然周期标签；打卡日历以服务端返回的 `startDay / endDay` 为准并用 UTC 日期分量计算，近 28 天网格注明实际日期范围；`getAnalytics` 与 `getStudentSynthesis` 传入同一业务截止日。
3. **P0-3 共享类型逐字节一致与学员契约**：同时修改 `shared/types.ts` 与 `miniprogram/utils/types.ts` 保持逐字节完全一致；`StudentSynthesisResponse` 增量添加 `overview.setCompletionPct: number | null`（`plannedSets === 0` 返回 `null` 隐藏内环并提示「暂无计划组」；有计划未完成返回 `0` 保留空内环；仅在学员白名单层 `Math.round`，不动教练端 1 位小数原契约）与 `trainedDays: string[]`（直接从当前区间有反馈的 `active` sessions 的计划业务日 `day` 去重升序提取，严禁读反馈提交时间或从 `loadSeries` 反推）。
4. **P0-4 学员海报最小适配类型与并发保护**：在 `pages/progress/index.json` 注册 `synthesis-poster`；提取海报最小展示结构兼容教练与学员两套响应（学员场馆名取自 `activeMembership.gym` 并核对归属，绝不注入 `coachNote / cycle / assessment.note`）；导出期间锁定 `{ ownerKey, range, theme, accent }`，组件销毁或归属切换时丢弃旧回调；保留教练端纸面浅/深手动选择优先于全局外观。
5. **P0-5 主焦点卡与本节留痕绑定真实身份**：教练端主焦点卡完全由现有 `dayBookings` 派生（微环为「当日预约完成率」，非今日显示所选日期，加载/失败禁用快捷入口）；仅当前日期存在有效未结课进度时显示「继续在练」，纯 `pinnedStudents` 显示「快捷进入」；多候选展示姓名或选人，禁止默认选首位静默建临场单；「本节操作记录」挂入 `sync-store.ts` 既有 `SessionBucket`（按教练/场馆/学员/日期/`planId`/`planInstanceId`/`reopenToken` 隔离），仅服务端成功返回且 bucket 仍有效时记录，重开独立、放弃重开清除、注销/切馆/销毁清空，文案明确「本次打开期间的操作记录」。

### P1 / P2 修订（强制执行）
- **P1-1 全页与原生窗口覆写**：`.screen.theme-light` / `.screen.theme-dark` 完整覆写全部中性/数据/警示变量并设 `min-height: 100vh; box-sizing: border-box;`；7 个页面全部接入，同步调 `wx.setNavigationBarColor` + `wx.setBackgroundColor`（防 iOS 橡皮筋露白/露黑），在页面初始数据与 `onShow` 早期刷新（不被 `busy/dirty` 提前 return 跳过）。
- **P1-2 TabBar 图标与底栏同步**：仅栈顶可见的 `pages/progress/index` 与 `pages/profile/index` 调用 `wx.setTabBarStyle`（附 `fail` 保护，无空 `catch`）；TabBar 选中图标通过低体积中性高对比图标或按 5 色配图 + `wx.setTabBarItem` 同步，避免固定 `#007AFF` 与五色割裂。
- **P1-3 Canvas 2D 订阅与 Node 兼容**：`canvas-charts.ts` 保持纯参数传入 `accent`（不引入 Node 无法解析的无扩展名运行时依赖），所有硬编码 `emerald / emeraldTint / emeraldText` 改为读主题调色板；`chart-surface.ts` 统一系统主题与手动外观分发并在 `detach/retry/resize` 清理，隐藏页仅标脏恢复重绘；`synthesis-poster` 与 `share-poster` 单独接入；同步更新 `verify-m4-canvas-poster.mjs` 断言保持完整覆盖。
- **P1-4 纯 WXSS 3D 肌群柔光与离线去色压缩**：压缩 `hero-atmosphere.jpg`（低饱和 ≤ 35 KiB）与 `muscle-sculpture-dual.jpg`（离线预处理为纯中性暗灰雕塑 ≤ 35 KiB，两张合计 ≤ 70 KiB）放入 `miniprogram/assets/`；WXSS 层彻底禁用 `filter` / `mix-blend-mode` / `aspect-ratio`，采用 `padding-top: 75%` 固定 4:3 容器 + 百分比热区 + 纯 WXSS 半透明/渐变柔光层；肌群数据绑定真实字段 `summary.muscleComparison`，胸肩合并热区但手臂保留独立明细。
- **P1-5 专注页手势限定 `.focus-heading`**：仅绑定标题文字区（避开 `scroll-view` / `<input>` / 按钮），补充普通触摸 `clientX / clientY` 类型到 `wx.d.ts`，处理 `touchcancel` / 多指 / `structuralPending`，滑动起止校验身份与焦点，复用 `jumpFocus` 切换。
- **P1-6 保护昨晚 `20:45` 六文件优化**：完整保留 `coachFilterId`、互斥抽屉、左色条与 `verify-v27-coach-sync.mjs` 新断言；不触碰无关的 `TASK-018` 与未跟踪文件。
- **P2 简化**：`activity-ring` 复用既有 `sessionPct` + 可空 `setPct`，仅新增 `dualTicks` 与 `accentColor` 及中心点击切换；预计算 60 刻度角度；新增 `tests/verify-v211-mp-theme-focus.mjs` 注册到 `tests/verify-all.mjs` 形成 20 套全量回归（含 SQLite + PGlite + `wcc.exe`/`wcsc.exe`）。

---

## 阶段 1 交接记录（2026-12-30 · Codex）

### 已完成

- 按第 5 章已过审修订实施阶段 1。双库共用的 `computeTrainingSynthesis` 从有反馈的区间内 `active` 计划业务日提取升序去重的 `trainedDays`。教练数据保留原精度，学员白名单只增加训练日与取整的 `overview.setCompletionPct`。无计划组为 `null`，计划未完成为 `0`。共享类型与小程序副本逐字节相同，未改表结构、数据库适配器和部署清单。
- 通过本机 System.Drawing 在内存中缩放、去色和编码。封面保留约 25% 饱和度，雕塑去除绿色高光并将暗背景过渡到 `#161A20`。未下载素材，未保留临时脚本。两张 JPG 共 69,179 字节。小程序目录文件合计 661,838 字节（约 646.3 KiB），微信打包后体积待开发者工具核验。

| 文件 | 尺寸 | 字节 |
| --- | --- | ---: |
| `miniprogram/assets/hero-atmosphere.jpg` | 800 × 450 | 35,338 |
| `miniprogram/assets/muscle-sculpture-dual.jpg` | 720 × 540 | 33,841 |

- 增加外观存储、三档模式、浅深五色变量、独立警示色与原生窗口同步。两个在用的蓝色选中图标改为深炭色，深色底栏用近白色版本，保留原 81 × 81 轮廓。仅在成果或我的位于栈顶时同步底栏。
- 四个 Canvas 组件共用系统事件订阅，支持手动外观、隐藏后恢复和清理。双环使用预计算的 60 个刻度。趋势保留指标色，选中点或柱和读数随主题变化。两种海报支持手动纸面选择，导出时检查版本与组件状态，学员小结额外核对会话、归属、区间及场馆，丢弃过期回调。绘图模块保留 Node 直接导入能力。
- 新增并登记 `tests/verify-v211-mp-theme-focus.mjs`，扩展 `tests/verify-m4-canvas-poster.mjs`。已核对 20:45 六个既有修改文件与 TASK-018 的内容哈希未变。未改七个页面、活库或其他未跟踪文件，未提交或推送。

### 验证结果

- `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0，20/20 套通过。全量运行中 `wcc.exe` 和 `wcsc.exe` 分别编译 7 页与 4 组件，均退出 0。
- SQLite 与 PGlite 均经 HTTP 验证空态、纯临场、计划未完成、混合计划、首尾业务日、超过 16 次后的逐日记录、跨馆拒绝及隐私哨兵。外观与 Canvas 测试覆盖十种组合、损坏存储、栈顶限制、重试与解绑、隐藏恢复、手动纸面优先和过期导出。未做微信真机交互或相册授权实测。

### 阶段 2 接线要点

1. 七个页面初始数据和 `onShow` 早期刷新 `themeClassFor(pref)`，根节点使用 `screen {{themeClass}}`。可见时订阅 `onAppearanceChange((pref, theme) => …)` 并调用 `applyPageChrome(pref, { isTabPage })`，隐藏或卸载时执行返回的解绑函数，避免重复注册或后台页覆盖导航栏。设置调用 `setAppearancePref({ mode })` 或 `setAppearancePref({ accent })`。
2. 成果页按 P0-1/P0-2 冻结和重验 `{ ownerKey, range, endDay }`，切馆、切账号清空数据与海报。两请求共用业务截止日，区分滚动 7/30/90/365 天与自然周期。日历按服务端首尾日用 UTC 日期分量计算。注册 `synthesis-poster`，传 `report="{{posterReport}}"` 与 `owner-key="{{ownerKey}}"`。归属键沿用 `[session.user.id, membership.gymId, membership.studentId].join(':')`。核对归属后保留学员响应的 `range`，仅附加 `gymBrand: { name: membership.gym.name }`，不传教练手记。
3. `activity-ring` 使用 `dual-ticks="{{true}}"`、`session-pct`、`set-pct`、`bind:centertap`。页面切换 `center-value` 与 `center-label` 展示负荷或出勤率，默认自动读取强调色，`accent-color` 可覆盖。保留 `null` 与 `0` 区别，无计划组时页面提示「暂无计划组」。肌群图用 `padding-top: 75%` 与百分比热区，读取 `summary.muscleComparison` 并保留手臂独立明细。
4. 教练焦点卡和操作记录按 P0-5 接入真实预约、有效在练进度、成功回包及对应 SessionBucket。仅在标题文字区使用 `WechatMiniprogram.ViewTouch`，处理多指、取消、结构变更、归属和焦点复核，复用 `jumpFocus`。阶段 2 继续补齐页面级回归和真机验证。

## 阶段 2 交接记录（2026-12-30 · Codex）

### 改动与复核

- `miniprogram/pages/{progress,profile,coach,login,today,exercise-detail,workout-complete}/index.{ts,wxml}`、`miniprogram/utils/theme.ts` 与 `miniprogram/typings/wx.d.ts` 接入页面初值、显示刷新、隐藏和卸载解绑。按栈顶页面实例复核，覆盖同路由不同实例和 `today` 立即重定向。仅成果、我的同步底栏。
- `miniprogram/pages/progress/index.{json,wxss}`、`miniprogram/utils/storage.ts` 配合成果页实现隐藏时切馆、换号或注销立即清空，按归属、区间和上海业务截止日校验回包及回退。滚动小结、UTC 打卡与自然周期趋势分开标注，双环区分无计划和 0%，肌群热区保留手臂明细，海报仅接收学员白名单、馆名及归属键。
- `miniprogram/pages/{profile,coach}/index.wxss`、`miniprogram/pages/coach/sync-store.ts` 配合双端三档五色设置、当日预约完成率与具名入口、带练浅深快切、标题滑切及只读记录。写入成功后复核桶、计划实例和重开身份，丢弃过期回包。保留 20:45 六文件的多馆标题、教练筛选、互斥抽屉、预约色条及 `tests/verify-v27-coach-sync.mjs` 既有新增断言。
- `tests/verify-v211-mp-theme-focus.mjs` 补齐七页订阅、跨馆清空、区间及海报隐私、焦点卡、手势、成功与失效回包、全部 WXSS 禁用属性及共享类型字节一致性回归。

### 验证与遗留

- Node 24.20.0 下 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0，**20/20 套通过**。SQLite、PGlite 均通过，`wcc.exe` 与 `wcsc.exe` 各实际编译 7 页 + 4 组件，均退出 0。共享类型逐字节一致。
- 本机内存紧张，早期复跑分别遇到 libcrypto 分配失败和 V8 Zone 内存不足。最终全量回归仅在当前进程设置 `UV_THREADPOOL_SIZE=2`，通过 D 盘临时启动脚本给 Node 传入 `--liftoff-only --wasm-num-compilation-tasks=1 --no-turbofan --optimize-for-size --max-old-space-size=192 --v8-pool-size=1 --max-semi-space-size=4`。保留全部套件、执行顺序和断言，未改项目启动配置。已清理本次临时目录。
- 小程序源目录合计 701,634 字节。微信预览包实际体积、不同屏宽热区与手势手感、真机系统主题切换和相册授权仍待验收。未提交或推送。

---

## 阶段 3 独立交叉审查记录（2026-12-30 · Antigravity / Gemini）

### 审查结论：**PASS WITH P2 NOTES（零 P0 / 零 P1 阻塞项）**

> 阶段 1 与阶段 2 均由 Codex（`gpt-6.3-astra`）开发，本阶段由异构模型 Antigravity（Gemini）逐项对照第 5 章红线独立审校源码并本地独立复跑全量门禁。

### 自动化门禁实测
- `npm.cmd run typecheck`：退出 0（Web + 小程序 TypeScript 零报错）
- `npm.cmd run build`：退出 0（`web-coach/dist/app.js` 1.4mb，148ms）
- `npm.cmd run verify:all`：退出 0，**20/20 全套通过**（默认 Node 配置直接运行，无低内存降级；SQLite + PGlite 全过；微信 `wcc.exe` 与 `wcsc.exe` 实际编译 7 页 + 4 组件退出 0）
- 静态红线核验：
  - `shared/types.ts` 与 `miniprogram/utils/types.ts` 逐字节完全一致（SHA256 相等）
  - 全 `miniprogram/` 扫描 `filter:` / `mix-blend-mode` / `aspect-ratio` / `<svg`：**0 违规**
  - 素材与包体：`hero-atmosphere.jpg`（35,338 B）+ `muscle-sculpture-dual.jpg`（33,841 B）合计 **69,179 B（67.6 KiB）**，无深蹲示范图；`miniprogram/` 总计 **701,634 B（685.2 KiB）**
  - 活库与隔离：`data/studio.sqlite` 零修改；既有 `20:45` 六文件优化与 `verify-v27-coach-sync.mjs` 新断言完整保留

### 逐项红线核查摘要
- **P0-1 / P0-2 / P0-3 / P0-4**：`server/synthesis.mjs` + `server/bookings.mjs` 双库共用且零 Schema 改动；`/api/mp/synthesis` 白名单仅新增 `trainedDays` 与学员层取整 `setCompletionPct`（无计划为 `null`、有计划未完成为 `0`），零私密手记泄露；`pages/progress/index.ts` 冻结并复验 `{ ownerKey, range, endDay }`，切馆/换号/注销立即清空数据与海报；滚动 `近 7/30/90/365 天` 与自然周期分离标注、UTC 日历无本地时区偏移；`synthesis-poster` 注册完整、带 `gymBrand` 与并发/归属丢弃保护。
- **P0-5 & P1-1 ~ P1-6**：7 页均挂 `screen {{themeClass}}`、初值与 `onShow` 刷新、非栈顶实例（含 `pages/today` 立即跳转）不残留订阅或覆写导航栏；`.screen.theme-light` / `.screen.theme-dark` 位于 `@media (prefers-color-scheme: dark)` 之后并锁定 `--alert-danger`；教练端主焦点卡严格派生自 `dayBookings`，`.focus-heading` 独立滑切复用 `jumpFocus`，只读「本次打开期间的操作记录」挂 `SessionBucket` 并做 `guardSession` 与计划实例校验。

### 非阻塞 P2 观察项（可留待真机验收后按需微调）
1. `miniprogram/pages/progress/index.wxss` 第 200 行 `.stage-delta.good` 文字色使用 `var(--data-emerald)`，浅色下改用 `var(--data-emerald-text)` 可把小号 21rpx 徽标对比度再略微提升。
2. `miniprogram/pages/coach/sync-store.ts` 第 391 行 `bucket.state.plan?.items[i].name` 在 `sameSession` 保护下安全，后续可顺手加可选链 `items[i]?.name`。

### 待人工微信开发者工具 / 真机核验项
- 微信开发者工具实际构建预览包体积、浅/深 3 档 + 5 色在真机导航栏/TabBar/Canvas 2D 上的实显效果、320–430px 屏宽下 3D 肌群热区对齐、`.focus-heading` 滑切手感与相册保存授权弹窗。
