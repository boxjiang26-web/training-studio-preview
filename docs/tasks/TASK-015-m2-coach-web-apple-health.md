# 任务单：Milestone 2 — 教练端 Web 重塑（Apple 健康双主题 + 场馆表现看板 + 4 项人工排课提效）

- **任务编号**：`TASK-015`
- **对应阶段**：V2 Milestone 2（分 `15A`、`15B` 两步串行交付）
- **当前负责人（Agent）**：Codex（实现）→ Antigravity（验收与浏览器复测）
- **状态**：已完成 ✅

---

## 1. 目标与范围

- **要解决的问题**：
  在 Milestone 1 多场馆 SaaS 后端底座之上，将 `web-coach/` 全面升级为面向真实训练场馆的独立专业教练/馆长/超管桌面端：落地 Apple 健康风格浅/深双主题视觉系统、完整多租户管理界面（超管建馆、馆长管教练与分配学员、6 位小程序绑定码发放）、可视化场馆与学员表现看板，以及弥补去 AI 后的 4 项高频人工排课提效套件。

- **包含范围（In Scope）**：
  1. **Step 15A（双主题视觉系统 + 多租户管理 + 绑码闭环 + 4 项排课提效）**：
     - `web-coach/api.ts`：统一 API 客户端（支持 `API_BASE_URL` 配置解耦，`window.__STUDIO_API_BASE__` 或 `<meta name="studio-api-base">`，默认同源 `credentials: 'include'`）。
     - `web-coach/theme.css` + `web-coach/style.css` + `web-coach/index.html`：Apple 健康风浅色（`#F2F2F7`/`#FFFFFF`）与深色（`#000000`/`#1C1C1E`）完整 CSS Variables 双主题（支持 `跟随系统 / 浅色 / 深色` 一键切换 + `localStorage` 持久化 + 首屏防闪烁脚本 + `tabular-nums` 等宽数字 + `<dialog>` 双主题适配）。
     - `web-coach/components/admin-panel.tsx`：平台超管场馆管理（列表、开通场馆并创建首位馆长、停用/启用场馆、切换进入活跃场馆工作台）。
     - `web-coach/components/gym-panel.tsx`：馆长工作台（场馆品牌/Logo/口号/默认周目标编辑、本馆教练建号/启停/重置密码、全馆学员按教练筛选与重新分配主责教练、本馆公开入馆码生成）。
     - `web-coach/app.tsx`：升级顶栏（场馆品牌徽标、多馆切换器、角色入口、主题切换、改密弹窗、退出）与学员侧栏（按教练筛选、绑定状态徽章、周目标 1–7 修改、7 天一次性 6 位绑定码生成与复制、解绑小程序账号、教练个人入馆码）。
     - `web-coach/components/day-editor.tsx`：抽离并增强日计划编辑器，落地 **4 项人工排课提效**：
       1. 复制历史日期课表到当前草稿（`POST /api/draft/copy`）；
       2. 从本馆训练模板直接导入单日草稿（`POST /api/draft/import-template`）；
       3. 草稿内动作上下调序（`上移`/`下移`）与一键清空未发布草稿（`POST /api/draft/delete`）；
       4. 处方选择 `%1RM` 时，基于该学员 `latestE1rms[item.name]` 行内调用 `calculateSuggestedLoadFrom1RM` 实时显示建议重量（kg）并支持一键转为 `kg` 负重。
  2. **Step 15B（Apple 健康风原生 SVG 图表 + 场馆表现看板 + 学员表现趋势 + 全量 Playwright 浏览器回归）**：
     - `web-coach/components/health-charts.tsx`：零重型依赖原生 SVG Apple 健康风图表组件（`ActivityRingSvg` 双闭环圆环、`HealthBarChart` 圆角柱状图带悬浮/点击读数、`HealthLineChart` 平滑渐变折线图带交互点选读数，全面适配浅/深双主题 CSS Variables）。
     - `web-coach/components/coach-overview.tsx`：Apple 健康风场馆/教练表现看板（4 张核心 KPI 卡片含闭环圆环、断练流失预警支持 `7天 / 14天 / 30天` 分段筛选、高 RPE/疼痛/低状态三色预警条、近期破 PR 学员喜报墙、可展开今日明细表）。
     - `web-coach/components/student-analytics-panel.tsx`：学员工作区内嵌 `日计划编排 | 表现趋势` 分段视图，落地 4 大 Apple 健康摘要卡片（本周闭环双环 + Weekly Streak、训练容量柱图 + RPE 折线、按动作切换的 1RM 折线 + 个人 PR 榜、晨起恢复折线 + 疼痛时间线 + 测评趋势 + 纯规则亮点文案），支持 `周 / 月 / 季 / 年` 分段切换。
     - `tests/verify-m2-coach-ui.mjs` + 接入 `tests/verify-all.mjs`：无头 Playwright 全流程浏览器 E2E 回归。

- **Explicit Non-Goals（严禁在本任务中擅自扩大范围）**：
  - 不做微信小程序端代码（留待 Milestone 3 / 4）。
  - 不重新引入任何 AI 功能、双向私信或旧 Web 学员端 / `trial` 模式。
  - 不引入 ECharts / Chart.js / Recharts 等重型第三方图表库，保持 `web-coach/dist/app.js` 轻量并由原生 SVG + CSS Variables 驱动浅/深双主题。
  - 不修改动作库 `server/catalog.json` 内容与 `server/exercise-media.mjs`。
  - 不改动现存活库 `data/studio.sqlite`。
  - 如非必要不改动后端核心表结构；如确需极小后端支撑字段，必须保持双库一致与现有 6 套 M1 回归全绿。

---

## 2. 视觉与交互契约

### 2.1 Apple 健康双主题 Token（`web-coach/theme.css`）

| Token | Light | Dark |
| :--- | :--- | :--- |
| `--bg-canvas` | `#F2F2F7` | `#000000` |
| `--bg-card` | `#FFFFFF` | `#1C1C1E` |
| `--bg-elevated` | `#F9F9FB` | `#2C2C2E` |
| `--border-subtle` | `rgba(60, 60, 67, 0.12)` | `rgba(255, 255, 255, 0.14)` |
| `--text-primary` | `#1C1C1E` | `#F5F5F7` |
| `--text-secondary` | `#6E6E73` | `#98989D` |
| `--accent-ring` | `#34C759` | `#30D158` |
| `--accent-volume` | `#FF3B30` | `#FF453A` |
| `--accent-orange` | `#FF9500` | `#FF9F0A` |
| `--accent-strength` | `#007AFF` | `#0A84FF` |
| `--accent-recovery` | `#AF52DE` | `#BF5AF2` |

### 2.2 静态资源与构建约束

- `esbuild web-coach/app.tsx --bundle --outfile=web-coach/dist/app.js --minify` 继续打包前端 TS/TSX；`web-coach/style.css` 可通过 `@import` 或由 `esbuild` / `server-core.mjs` 静态服务加载（注意 `Dockerfile` 与 `server/server-core.mjs` 的 `STATIC_FILES` 必须与 `web-coach/index.html` 引用的样式表保持一致，推荐直接在 `web-coach/style.css` 顶部汇总主题 Token 或同步配置 `/theme.css` 并在 `Dockerfile` 拷贝，确保生产容器零 404！）。
- `launcher/launch.mjs` 需递归检查 `web-coach/`（含 `web-coach/components/`）与 `shared/` 的 mtime，避免修改子目录组件后启动器未触发自动重构建！

---

## 3. 验收标准（Definition of Done）

- [x] `npm.cmd run typecheck` 通过（零报错，`noImplicitAny` 保持启用）
- [x] `npm.cmd run build` 通过（打包产物正常且 `Dockerfile` 静态校验通过）
- [x] `launcher/launch.mjs` 正确检测 `web-coach/components/` 子目录变更
- [x] `npm.cmd run verify:all` 全量通过（原有 6 套 M1 套件 + 新增 `tests/verify-m2-coach-ui.mjs` 浏览器 E2E 回归）：
  - 超管建馆 / 启停 / 切换场馆
  - 馆长修改场馆品牌 / 建教练 / 停用与重置密码 / 重新分配学员 / 公开入馆码
  - 教练生成与解绑 6 位绑定码、修改周目标
  - 浅色 / 深色双主题实时切换与计算样式校验
  - Apple 健康场馆表现看板（闭环圆环 SVG、7/14/30 天断练预警、高 RPE/疼痛/低状态预警、近期 PR 喜报墙）
  - 学员表现趋势视图（周/月/季/年切换、4 张摘要卡 + 交互式 SVG 图表 + 规则亮点）
  - 4 项人工排课提效（复制历史日、导入本馆模板、动作上下调序与清空未发布草稿、`%1RM` 行内自动换算建议重量并一键套用）
  - 0 `pageerror`、0 异常 HTTP 4xx/5xx、现存活库 `data/studio.sqlite` 未受触碰

---

## 4. 交接记录（由执行 / 验收 Agent 追加）

*待 Milestone 2 实施完成后追加。*


### 2026-12-15 · Step 15A · Codex 交接

- 已完成统一 API 客户端、首屏主题解析与三档切换、教练工作台和弹窗双主题。新增平台与场馆管理面板、学员筛选和归属管理、绑码与入馆码、改密和跨馆切换。超管无本馆教职身份时需选择在职教练建档或签发公开入馆码。
- 已抽离 DayEditor，支持历史日复制、本馆模板导入、动作上下调序、清空未发布草稿及基于年度分析最新 1RM 的建议重量换算。复制、导入和清空携带当前 rev，遇本地未保存编辑时先确认。
- 已注册 /theme.css 并同步 Docker 复制清单和静态资源回归。启动器递归检查 web-coach、shared、server，跳过 dist。
- npm.cmd run typecheck、npm.cmd run build、npm.cmd run verify:all 均退出 0。现有 6 套回归全部 PASS（saas-auth、tenant-isolation、training-invariants、analytics-pr、migration、pg-dockerfile）。另以 Node 隔离检查 API 地址优先级、凭据和错误处理、首屏及系统主题变化、启动器嵌套目录和 dist 排除逻辑，均通过。验证使用临时目录，未操作 data/studio.sqlite。
- 留待 15B 完成 CoachOverview 重设计、趋势视图、SVG 图表和 Playwright E2E。15A 未做真实浏览器视觉与交互验收，需复测多角色跨馆、弹窗、绑码及排课操作。

### 2026-12-15 · Step 15B · Codex 交接

- 已将总览迁至 `web-coach/components/coach-overview.tsx`，删除原位置旧组件。四张指标卡汇总周闭环率、今日完成与待练、风险条数和近 7 日 PR。断练按 7、14、30 天重查，三类状态预警和 PR 可直达对应学员的训练日，今日明细可展开。
- 新增原生 SVG 单双环、圆角柱图、渐变折线图及共用的 PR 读数和分段控件。学员趋势支持周、月、季、年，展示接口规则亮点、连续达标、容量、RPE、分动作 Epley 1RM、历史 PR、恢复、疼痛与测评。区间测评按同项目同单位计算相邻差值，侧栏修正成绩后同步更新。切换编排与趋势保留同一学员同一天的未保存编辑。
- 更新双主题样式和内嵌站点图标。以无头浏览器检查浅深两套画面，修正多位数纵轴换行和疼痛标签颜色覆盖。1440、1024、768、390 像素视口均检查过，未发现整页横向溢出。
- 新增 `tests/verify-m2-coach-ui.mjs` 并接入 `tests/verify-all.mjs`。实测超管建馆与启停、馆长管理与重新分配、教练发码、小程序 API 绑定与反馈、解绑、断练阈值、图表空态和单点及多点读数、键盘交互、测评联动，以及复制、模板、调序、清空和负荷换算。96 kg 的 80% 按 2.5 kg 步进得到 77.5 kg，已核实保存结果。浏览器页面异常 0，HTTP 4xx/5xx 0。另以无效的 `STUDIO_BROWSER_CHANNEL` 复跑，自动回退成功。
- `npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0。`noImplicitAny` 保持开启，saas-auth、tenant-isolation、training-invariants、analytics-pr、migration、pg-dockerfile、m2-coach-ui 七套全部 PASS。仅使用隔离目录与合成数据，未操作 `data/studio.sqlite`，验证后剩余 `.tmp-verify-*` 目录 0。
- 验证边界为本机无头 Chromium 系浏览器与隔离 SQLite，PG 和 Dockerfile 沿用静态校验。未进行云端 PostgreSQL 实例或微信真机验收。运行浏览器套件需有可启动的指定通道、Chrome、Edge 或 Playwright Chromium。交由 Antigravity 集成验收。

### 2026-12-15 · Antigravity · Milestone 2 集成验收与复审

- 独立审阅了 `web-coach/theme.css`、`web-coach/components/health-charts.tsx`、`web-coach/components/coach-overview.tsx`、`web-coach/components/student-analytics-panel.tsx`、`web-coach/components/day-editor.tsx` 与 `Dockerfile`。
- 独立复跑全部验收门禁：`npm.cmd run typecheck`（0 错）、`npm.cmd run build`（1.3 MB）、`npm.cmd run verify:all`（7/7 PASS，含完整 Playwright 多角色浏览器 E2E 回归 `m2-coach-ui`）。
- 确认无 `.tmp-verify-*` 残留，现存活库 `data/studio.sqlite` 未受触碰。**Milestone 2 验收通过**，提交并推送至 `origin/main` 后立即启动 Milestone 3。
