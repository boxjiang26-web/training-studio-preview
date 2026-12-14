# 任务单：Milestone 3 — 微信原生小程序学员端（完整训练闭环）

- **任务编号**：`TASK-016`
- **对应阶段**：V2 Milestone 3
- **当前负责人（Agent）**：Codex（实现）→ Antigravity（验收与复测）
- **状态**：已完成 ✅（自动化验收与原生编译全过；微信真机待上线配域名实测）

---

## 1. 目标与范围

- **要解决的问题**：
  落地基于微信原生技术栈（WXML + WXSS + TypeScript）的独立学员端小程序工程 `miniprogram/`，实现 Apple 健康风浅/深双主题底座、微信登录与 6 位绑定码/跨馆切换、晨起打卡、健身房单手逐组记录（±2.5kg、休息计时、本地防丢暂存、单向日志与疼痛标记）及动作示范查看，并与后端 `/api/mp/*` 完成全链路自动化联调验证。

- **包含范围（In Scope）**：
  1. **小程序工程底座与浅/深双主题**：
     - `miniprogram/project.config.json`（可直接导入微信开发者工具，`useCompilerPlugins: ["typescript"]`，`urlCheck: false` 本地联调友好）。
     - `miniprogram/app.json`（`darkmode: true`、`themeLocation: "theme.json"`、3 Tab：`pages/today/index` 今日 / `pages/progress/index` 成果 / `pages/profile/index` 我的 + `pages/login/index`、`pages/workout-complete/index`、`pages/exercise-detail/index`）。
     - `miniprogram/theme.json`、`miniprogram/app.wxss`（Apple 健康风浅色 `#F2F2F7`/`#FFFFFF` 与深色 `#000000`/`#1C1C1E` + 4 个语义强调色，与 `web-coach/theme.css` 100% 统一）。
     - `miniprogram/tsconfig.json` + 自包含 `miniprogram/typings/wx.d.ts`（零额外外部依赖即可 `tsc -p miniprogram/tsconfig.json --noEmit` 严格校验）。
  2. **核心工具层（`miniprogram/utils/`）**：
     - `config.ts`：可配置 `API_BASE_URL`（默认 `http://127.0.0.1:4186`，支持存储覆盖以便真机/云端切换）。
     - `types.ts`、`strength-calc.ts`：与 `shared/types.ts`、`shared/strength-calc.ts` 完全对齐的领域类型与纯计算模块。
     - `api.ts`：`wx.request` Promise 封装（自动附带 `Authorization: Bearer <token>`，处理 `401` 清理会话并跳回登录页，覆盖全部 `/api/mp/*` 接口）。
     - `storage.ts`：单日训练本地草稿持久化（按 `gymId + studentId + day` 隔离保存逐组勾选、实际负重/次数、RPE、疼痛标记与单向日志，提交成功后自动清理）。
     - `format.ts`：本地日期、ISO 周历（周一至周日）、处方标签与 12 个标准疼痛部位常量。
  3. **6 个原生页面完整闭环**：
     - `pages/login/index`：`wx.login()` 静默登录、受控开发联调登录（`dev:<tag>` + 自定义后端地址，适配 `ALLOW_DEV_MP_LOGIN=1`）、支持扫码场景参数 `scene`/`code` 与手工输入 6 位绑定码认领档案或自助入馆。
     - `pages/today/index`（Tab 1）：场馆品牌头部、周历切日与回今日、晨起状态打卡（睡眠/精力/酸痛/状态 1–5 分与备注）、健身房单手逐组记录（±2.5kg / ±1 步进、kg/lb 切换、实时吨位与 Epley 1RM 预览、动作示范跳转）、底部悬浮组间倒计时条（联动 `restSec`、±15s、暂停/继续、跳过、到点震动）、本地草稿自动防丢、RPE 1–10 + 单向训练日志备注 + 折叠疼痛部位多选/分值提交。
     - `pages/workout-complete/index`：课后完成总结页（展示本场吨位、完成组数、周闭环进度、Weekly Streak、新刷新 PR 徽章与场馆品牌尾注；预留 M4 战报长图入口）。
     - `pages/progress/index`（Tab 2）：对接真实 `/api/mp/analytics` 与 `周/月/季/年` 切换，以 Apple 健康卡片流呈现本周闭环指标、连续达标周数、亮点摘要、PR 榜、容量/RPE/恢复与测评汇总（M4 升级为 Canvas 2D 交互图表）。
     - `pages/profile/index`（Tab 3）：已加入场馆列表与一键跨馆切换、输入 6 位绑定码加入新场馆、每周训练目标（1–7 次）与体征/伤病档案编辑、已发周期周快捷跳转与已发送周期报告查看、退出登录。
     - `pages/exercise-detail/index`：对接 `/api/mp/exercises`，支持单动作示范查看（名称、分类、肌群、器械、要领、`<video>` 与循环 GIF 切换）及动作检索浏览。
  4. **脚本与全量回归接入**：
     - 更新 `package.json` 使 `npm.cmd run typecheck` 同时校验 Web 与 `miniprogram/tsconfig.json`。
     - 新增 `tests/verify-m3-miniprogram.mjs` 并接入 `tests/verify-all.mjs`（8/8 套件）：校验工程配置文件完整性、`theme.json` 浅深键值全覆盖、`strength-calc.ts` 双端计算一致性、以及以轻量 `globalThis.wx` 适配器直连隔离测试后端完整跑通 `miniprogram/utils/api.ts` + `storage.ts` 全链路闭环（登录 → 绑码 → 跨馆切换 → 打卡 → 本地草稿暂存与清理 → 反馈与 PR → 四档趋势统计 → 周期报告与动作库 → 退出与 401 清理）。

- **Explicit Non-Goals（留待 Milestone 4）**：
  - 本阶段不做原生 Canvas 2D 活动圆环、触摸十字准星折线/柱状图与高清训练战报长图导出（留待 `TASK-017` Milestone 4）。
  - 不改动动作库外链视频内容与媒体转码方案。
  - 不触碰现存活库 `data/studio.sqlite`，不留 `.tmp-verify-*` 临时目录。
  - 严禁引入任何 AI 或双向聊天代码。

---

## 2. 验收标准（Definition of Done）

- [x] `npm.cmd run typecheck` 通过（含 `web-coach`、`shared` 与 `miniprogram/tsconfig.json`，零报错）
- [x] `npm.cmd run build` 通过
- [x] `npm.cmd run verify:all` 全量 8/8 套件通过（含新增 `m3-miniprogram`）
- [x] `miniprogram/` 已配置为独立导入目录，所有页面四件套（`.ts`/`.wxml`/`.wxss`/`.json`）齐全，深浅双主题配置完整
- [x] 现存活库 `data/studio.sqlite` 未受触碰

---

## 3. 交接记录（由执行 / 验收 Agent 追加）

### Step 16 · 2026-12-15 · Codex → Antigravity

- **交付**　完成原生 TypeScript 工程、双主题、三个文字 Tab 和六个页面。已接入 15 个学员接口，覆盖扫码与登录、绑定与切馆、晨起打卡、逐组训练和计时、单向日志与疼痛记录、课后 PR、四档成果、档案、周期报告和动作示范。导入与本地联调方法见 [小程序说明](../../miniprogram/README.md)。
- **数据边界**　草稿按服务器、账号、场馆、学员和日期隔离，恢复时核对发布计划 ID。成功提交清理草稿，再次查看时展示只读反馈。未修改服务端或数据库结构。
- **验证**　Node.js 24.20.0 下，`npm.cmd run typecheck`、`npm.cmd run build`、`npm.cmd run verify:all` 均退出 0。八套回归全部通过。新增套件使用内存存储与 Node fetch 模拟微信接口，直连隔离实例，覆盖计算一致性、完整训练流程、切馆并发读取、重复提交和退出后 401 清理。测试目录已清理。
- **原生编译**　本机微信开发者工具的 `wcc.exe` 和 `wcsc.exe` 编译六页模板、页面样式与全局样式均退出 0。用合成数据运行了六页编译后的模板渲染函数，检查了组次、重量及次数绑定。
- **待复测**　尚未在开发者工具图形界面或真机实测微信凭证、扫码唤起、深浅主题切换、输入键盘、后台恢复与振动、视频及 GIF 播放。现有基础库中 35 个动作没有视频源，页面会显示缺少示范。正式环境需配置 AppID、服务端凭证、HTTPS 合法域名并关闭开发登录。Canvas 2D 和海报导出留给 TASK-017。

### 2026-12-15 · Antigravity · Milestone 3 集成验收与复审

- 独立审阅了 `miniprogram/app.json`、`miniprogram/theme.json`、`miniprogram/utils/api.ts`（含并发切馆锁与过期请求丢弃）、`miniprogram/pages/progress/index.ts` 与 `miniprogram/pages/workout-complete/index.ts`。
- 独立复跑全部验收门禁：`npm.cmd run typecheck`（Web + MiniProgram 双严格校验 0 错）、`npm.cmd run build`、`npm.cmd run verify:all`（8/8 PASS，含 `m2-coach-ui` 与 `m3-miniprogram`）。
- 确认无 `.tmp-verify-*` 残留，现存活库 `data/studio.sqlite` 未受触碰。**Milestone 3 验收通过**，提交推送至 `origin/main` 后立即启动收官阶段 Milestone 4。
