# 任务单：DeepSeek 虚拟学员双入口沙盒（网页交互 + 夜间 Harness CLI）

- **任务编号**：`TASK-013`
- **对应阶段**：Phase 4
- **当前负责人（Agent）**：Antigravity
- **状态**：已完成

---

## 1. 目标与范围

- **要解决的问题**：
  1. 当前处于“1 位真实教练、暂无真实学员”的打磨阶段，缺少连续多周、多角色、有真实波动（疲劳、偷懒、超负荷、伤痛反馈、对话提问）的数据流，难以完整验证对标 ReadyNex 的预警、记忆、报告与 AI 排课闭环。
  2. 需要既能在本地网页工作台随时互动体验，也能在另一台电脑通过 `deepseek harness` 夜间无人值守启动批量模拟。
- **包含范围（In Scope）**：
  - 双数据库（SQLite + PostgreSQL）同库打标隔离：`students.is_simulated`（`INTEGER NOT NULL DEFAULT 0`）与 `students.sim_persona`（SQLite `TEXT` / PG `JSONB`）。
  - 沙盒安全开关：免登录试验模式默认开启；启用 `COACH_PASSWORD` 生产认证时默认关闭（需显式 `ENABLE_SIMULATOR=1` 才允许调用）。
  - 新增共享核心引擎 `simulator.mjs`：
    - 内置 7 名差异化典型人设（力量举进阶、膝伤篮球爆发、高压熬夜减脂、跑者力量补强、居家徒手新手、过载高 RPE 狠人、肩颈康复）。
    - `seedSimulatedRoster`：幂等创建虚拟学员、填充结构化档案与「模拟测试团」、回填 1–8 周（默认 3 周）逼真历史训练计划/逐组负重日志/RPE/疼痛标记/晨起状态/测评成绩与起始消息；可选为当日预排测试课表。
    - `stepSimulationDay`：混合引擎（体能规则管重量与疲劳基线 + DeepSeek 生成贴合人设的执行微调、疼痛反馈、训练备注与自然聊天回复；未配 `DEEPSEEK_API_KEY` 或显式 `useAi=false` 时走本地确定性仿真并明确标注 `engineMode: 'local'`）。
    - `clearSimulatedData`：单事务彻底清空所有 `is_simulated = 1` 学员及其全部关联记录，**严禁触碰任何真实学员（`is_simulated = 0`）**。
  - 新增教练端 HTTP API：
    - `GET /api/coach/sim/status?day=YYYY-MM-DD`
    - `POST /api/coach/sim/seed`
    - `POST /api/coach/sim/step`
    - `POST /api/coach/sim/clear`
  - 新增前端组件 `sim-sandbox.tsx` 并在 `roster.tsx` / `coach-overview.tsx` 清晰标注 `[模拟]` 标识。
  - 新增无人值守 CLI `simulate-athletes.mjs` 与 `package.json` 脚本（`sim:status` / `sim:seed` / `sim:step` / `sim:clear`），支持 `--days N`、`--weeks N`、`--local-only`、`--json`、`--report <path>`、`--url <STUDIO_URL>` 及自动加载本地 `.env`。
  - 新增自动化验证脚本 `verify-simulator.mjs` 并纳入 `verify-all.mjs`；更新 `README.md` 补充夜间 harness 使用命令。

## 2. 架构与接口契约

### 数据表变更（SQLite & PostgreSQL 同步）
- `students` 新增列：
  - `is_simulated INTEGER NOT NULL DEFAULT 0`
  - `sim_persona`（SQLite `TEXT` / PG `JSONB`，可空）

### API 契约
- 所有 `/api/coach/sim/*` 接口仅教练可访问（学员返回 `403`）；沙盒未启用时返回 `403`。
- `POST /api/coach/sim/seed`：`{ weeks?: 1..8, day?: YYYY-MM-DD, includeTodayPlan?: boolean }`
- `POST /api/coach/sim/step`：`{ day?: YYYY-MM-DD, studentIds?: number[], useAi?: boolean }`
- `POST /api/coach/sim/clear`：`{}`

### 涉及文件
- `simulator.mjs`、`simulate-athletes.mjs`、`sim-sandbox.tsx`、`db-sqlite.mjs`、`db-postgres.mjs`、`server-core.mjs`、`roster.tsx`、`coach-overview.tsx`、`app.tsx`、`types.ts`、`style.css`、`package.json`、`Dockerfile`、`README.md`、`verify-simulator.mjs`、`verify-all.mjs`

## 3. 验收标准（Definition of Done）

- [x] `npm run typecheck` 与 `npm run build` 通过
- [x] SQLite / PostgreSQL 与 `Dockerfile` 同步（`verify-phase0.mjs` 通过）
- [x] `verify-simulator.mjs` 通过（批量回填历史、今日打卡与回复教练消息幂等防重、真实学员零污染一键清场、学员越权 403、CLI `--local-only --json` 正常执行）
- [x] 本地回归不触发外部 DeepSeek 费用调用，且夜间配置 `.env` 后可直接切换真实 DeepSeek 驱动

## 4. 交接记录
- **实现摘要**：新增 `simulator.mjs`、`simulate-athletes.mjs`、`sim-sandbox.tsx`、`verify-simulator.mjs` 与 `package.json` `sim:*` 脚本，并在 `README.md` 补充夜间 harness CLI 说明。
- **夜间另一台电脑启动命令示例**：
  - 在根目录创建 `.env`（写入 `DEEPSEEK_API_KEY=...` 与可选 `DEEPSEEK_MODEL=deepseek-chat`）
  - 运行 `node simulate-athletes.mjs --seed --step --weeks 3 --days 7 --json --report sim-report.json`
