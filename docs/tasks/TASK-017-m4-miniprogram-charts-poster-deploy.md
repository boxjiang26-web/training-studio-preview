# 任务单：Milestone 4 — 小程序 Apple 健康 Canvas 2D 可视化 + PR 庆祝 + 场馆战报长图 + 部署文档

- **任务编号**：`TASK-017`
- **对应阶段**：V2 Milestone 4（V2 收官阶段）
- **当前负责人（Agent）**：Codex（实现）→ Antigravity（验收、复测与收官同步）
- **状态**：已完成 ✅（V2 全部 4 个里程碑自动化验收与原生编译全过；微信真机与云端生产按 `docs/deployment.md` 上线复测）

---

## 1. 目标与范围

- **要解决的问题**：
  为微信原生小程序补齐 Apple 健康风格原生 Canvas 2D 交互图表与课后正反馈裂变闭环（闭环双环、4 大摘要交互趋势图、深浅双主题实时重绘、课后 PR 破纪录庆祝与带场馆品牌水印的高清训练战报长图），并收尾 V2 完整部署指南与根文档。

- **包含范围（In Scope）**：
  1. **Canvas 2D 类型扩展与纯绘图引擎**：
     - 扩展 `miniprogram/typings/wx.d.ts`（Canvas 2D 上下文、`createSelectorQuery`、`canvasToTempFilePath`、`saveImageToPhotosAlbum`、`showShareImageMenu`、`previewImage`、`getAppBaseInfo`、`getWindowInfo`、`onThemeChange`/`offThemeChange`、`getSetting`/`openSetting`、`Component` 完整生命周期与 `properties`/`observers` 类型）。
     - 新增 `miniprogram/utils/canvas-charts.ts`：
       - `getThemePalette(theme)` 与 `resolveSystemTheme()`（严格对齐 Apple 健康风浅/深双色 Token）；
       - `drawActivityRings`（双同心圆环 + 圆角端头 + 满环高光 + 等宽居中百分比）；
       - `computeChartGeometry` & `hitTestChartIndex`（纯几何与触摸命中计算，防 0 点/单点/平直线除零与 `NaN`）；
       - `drawBarChart`（圆角柱状图 + 选中高亮 + 触摸准星线 + Y 轴参考刻度）；
       - `drawLineChart`（水平切线平滑贝塞尔折线 + 面积渐变 + 选中光晕点 + 触摸准星线）；
       - `drawWorkoutPoster`（750×1240 高清训练战报长图，支持浅/深战报切换、场馆 Logo/首字母徽章、双闭环圆环、连续达标周数、本场吨位/组数/RPE、新刷新 PR 荣耀徽章区、核心动作摘要与场馆品牌水印）。
  2. **3 个原生自定义组件（`miniprogram/components/`）**：
     - `components/activity-ring/`：`<canvas type="2d">` 封装，按 DPR 自动高清缩放，响应属性与 `wx.onThemeChange` 实时重绘。
     - `components/trend-chart/`：`<canvas type="2d">` + `touchstart`/`touchmove`/`touchend` 十字准星滑动读数（顶部实时展示命中日期与数值），支持 `bar` 与 `line` 两种模式及空态提示。
     - `components/share-poster/`：`<canvas type="2d">` 战报渲染与导出，支持 `浅色战报 / 深色战报` 切换、`canvasToTempFilePath` 导出 PNG、保存相册（含拒绝权限引导 `openSetting`）及微信转发（`showShareImageMenu` + `previewImage` 兼容回退）。
  3. **升级 `pages/progress/index` 与 `pages/workout-complete/index`（及 `pages/today/index` 战报载荷补全）**：
     - `pages/progress/index`：接入 `<activity-ring>` 与 4 张 Apple 健康交互卡片（周闭环与 Weekly Streak、训练容量柱图 + RPE 折线、按动作切换的 Epley 1RM 折线 + PR 荣誉榜、晨起恢复折线 + 疼痛时间线 + 体能测评），保持 `周 / 月 / 季 / 年` 切换与规则亮点。
     - `pages/workout-complete/index`：升级为课后 PR 破纪录庆祝页（有 `newPrs` 时呈现专属 PR 庆祝卡片与动效），内嵌 `<activity-ring>` 与 `<share-poster>` 实现一键生成/保存/转发场馆品牌战报长图；`pages/today/index.ts` 提交成功后补全 `day`、`studentName`、`rpe`、`completedSets`、`plannedSets`、`topExercises` 至 `app.completion`。
  4. **收尾 V2 文档**：
     - 重写根目录 `README.md` 全面对齐 V2（移除旧 V1 免登录/AI/私信说明，清晰给出 Monorepo 结构、启动命令、迁移工具与验证门禁）。
     - 新增 `docs/deployment.md`（国内云服务器 Docker + PostgreSQL + HTTPS ICP 备案域名部署方案、微信云托管 CloudRun 容器部署方案、微信小程序合法域名与生产环境变量配置清单）。
     - 同步更新 `miniprogram/README.md`（补充 Canvas 2D 图表与战报导出验收要点）。
  5. **自动化测试回归（9/9 全绿）**：
     - 新增 `tests/verify-m4-canvas-poster.mjs` 并接入 `tests/verify-all.mjs`：
       - 以记录型 Mock Canvas 2D 上下文直接校验 `drawActivityRings`、`drawBarChart`、`drawLineChart`、`drawWorkoutPoster` 在浅色/深色主题、0 点/1 点/常值/多点与有/无 PR 场景下零 `NaN`/`Infinity` 坐标、命中测试精确、PR 徽章与场馆水印文字准确绘制；
       - 校验 3 个自定义组件四件套与页面 `usingComponents` 注册完整；
       - 若本机存在微信开发者工具 `wcc.exe` / `wcsc.exe`，验证全部页面与组件原生模板/样式编译退出码为 0。

- **Explicit Non-Goals**：
  - 不改动动作库外链视频与媒体转码方案（保留远期专项）。
  - 不引入重型第三方小程序图表库（坚持自研原生 Canvas 2D）。
  - 不触碰现存活库 `data/studio.sqlite`，不留 `.tmp-verify-*` 临时目录。

---

## 2. 验收标准（Definition of Done）

- [x] `npm.cmd run typecheck` 通过（Web + MiniProgram 双严格校验 0 报错）
- [x] `npm.cmd run build` 通过
- [x] `npm.cmd run verify:all` 全量 9/9 套件通过（含新增 `m4-canvas-poster`）
- [x] 3 个自定义组件与 6 个页面原生 WXML/WXSS 编译通过
- [x] `README.md`、`docs/deployment.md`、`miniprogram/README.md` 完整准确、无任何旧 V1 AI/私信/试验模式残余描述
- [x] 现存活库 `data/studio.sqlite` 未受触碰

---

## 3. 交接记录（由执行 / 验收 Agent 追加）

### Step 17 · 2026-12-15 · Codex 实现交接

- **小程序**　扩展微信类型，新增 Canvas 2D 绘图与画布生命周期管理、活动双环、触摸趋势图、场馆战报三个组件。成果页保留周/月/季/年和规则亮点，接入容量、RPE、分动作 Epley 1RM、晨起恢复、PR、疼痛时间线和测评。
- **完成页与战报**　反馈提交后用当前场馆学员姓名、训练日、RPE、组数和服务端动作指标补全载荷。同名动作合并后按容量、完成组数降序取前四。首次 PR 标注首次，后续展示增量。浅深 PNG 为 750 × 1240，每页最多 5 项 PR，超过后逐页保存或分享。未加载 Logo 时显示场馆首字。
- **文档**　重写根 README，补充学员端验收步骤，新增国内云服务器和微信云托管部署、内网、环境变量与发布检查指南。
- **回归**　更新 M3 反馈与动作切换断言，新增 M4 记录型 Canvas、组件生命周期、权限重试、预览回退及模板编译检查。Node.js 24.20.0 下 `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 最终退出码均为 0。9/9 PASS，含 `m3-miniprogram` 与 `m4-canvas-poster`。本机微信开发者工具 `wcc.exe`、`wcsc.exe` 编译 6 页和 3 组件均退出 0。使用合成数据在 Chromium Canvas 额外检查浅深战报、长动作名与多条 PR 排版。
- **数据隔离**　验证使用独立临时目录与合成数据，未操作 `data/studio.sqlite`。结束时工作区未发现 `.tmp-verify-*` 目录。
- **待复测与风险**　未连接真实微信账号或手机，需用体验版核对 iOS / Android 触摸、主题、Logo 域名、相册授权与微信分享。未部署生产实例。现有 PostgreSQL 适配器默认不校验远端证书，需在上线前按部署指南核对私网与 TLS 策略。

### 2026-12-15 · Antigravity · Milestone 4 及 V2 收官集成验收

- 独立审阅了 `miniprogram/utils/canvas-charts.ts`、`README.md` 与 `docs/deployment.md`（确认文档零旧 V1 AI/私信/试验残余，部署清单与安全注意事项完备）。
- 独立复跑全部最终验收门禁：`npm.cmd run typecheck`（Web + MiniProgram 双严格校验 0 错）、`npm.cmd run build`（1.3 MB）、`npm.cmd run verify:all`（9/9 PASS，含 Playwright `m2-coach-ui`、`m3-miniprogram`、`m4-canvas-poster` 及本机微信 `wcc.exe`/`wcsc.exe` 6 页 + 3 组件原生编译退出码 0）。
- 全仓源码扫描确认零 AI / DeepSeek / `messages` / `/api/trial` 残留；无 `.tmp-verify-*` 残留；现存活库 `data/studio.sqlite` 全程未受触碰。
- 结论：**Milestone 4 及 V2 整体交付验收通过**，提交并推送至 `origin/main`。
