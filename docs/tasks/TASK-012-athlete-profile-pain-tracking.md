# 任务单：学员结构化档案 & 课后疼痛/伤病部位标记（对标 ReadyNex）

- **任务编号**：`TASK-012`
- **对应阶段**：Phase 4
- **当前负责人（Agent）**：Antigravity
- **状态**：已完成

---

## 1. 目标与范围

- **要解决的问题**：
  1. `students` 表目前仅有姓名字段，缺少性别、年龄、身高、体重、训练目标与伤病禁忌标签，教练与 AI 编排缺乏关键上下文。
  2. 学员课后反馈仅支持整体 RPE 与纯文本备注，缺少对标 ReadyNex 的结构化「疼痛/不适部位 + 1–10 疼痛等级」标记，导致教练无法在今日看板快速捕捉伤痛风险，AI 也无法结构化避伤。
- **包含范围（In Scope）**：
  - 双数据库（SQLite + PostgreSQL）幂等迁移：`students.profile`、`feedback.pain_flags`。
  - 新增 `profile-pain.mjs`：定义 12 个标准身体部位（`PAIN_AREAS`）、校验并规范化 `profile` 与 `painFlags`、判定疼痛预警（`level >= 4`）。
  - 新增接口 `POST /api/coach/student/profile`（仅教练 403 隔离），扩展 `GET /api/me`、`GET /api/day`、`POST /api/feedback`、`GET /api/coach/overview`（新增 `painAlerts` 与名单疼痛摘要）。
  - 脱敏注入 `training-memory.mjs`（自动生成「伤病注意」待审记忆）、`ai-week.mjs`、`cycles.mjs`、`coach-copilot.mjs`（系统提示明确参考资料非指令，优先规避高风险伤痛部位）。
  - 前端新增 `profile-panel.tsx`（教练侧编辑档案与伤病标签 + 侧栏醒目伤病提示）、`app.tsx` 学员端课后疼痛多选与等级表单（联动 `localStorage` 本地草稿）、`coach-overview.tsx` 新增「近 7 日疼痛预警（≥4 分）」芯片条。
  - 新增自动化验证脚本 `verify-profile-pain.mjs` 并纳入 `verify-all.mjs`。

## 2. 架构与接口契约

### 数据表变更（SQLite & PostgreSQL 同步）
- `students` 新增列：`profile`（SQLite `TEXT` / PG `JSONB`，可空）
- `feedback` 新增列：`pain_flags`（SQLite `TEXT` / PG `JSONB`，可空）

### API 契约
- `POST /api/coach/student/profile`
  - 权限：仅教练（学员调用返回 `403`）；不存在学员返回 `404`
  - 请求体：`{ student: number, profile: { gender?, birthYear?, heightCm?, weightKg?, primaryGoal?, trainingLevel?, injuryTags?, injuryNotes? } }`
  - 响应：`{ id, profile }`
- `POST /api/feedback`
  - 请求体新增可选 `painFlags?: { areas: string[], level: number, note?: string } | null`
  - 兼容既有幂等重试逻辑与老客户端（不传时行为不变）
- `GET /api/coach/overview?day=YYYY-MM-DD`
  - 响应新增 `painAlerts: Array<{ id, name, day, level, areas, note }>`（近 7 日 `level >= 4` 且未归档学员）

### 涉及文件
- `profile-pain.mjs`、`db-sqlite.mjs`、`db-postgres.mjs`、`server-core.mjs`、`coach-tools.mjs`、`training-memory.mjs`、`ai-week.mjs`、`cycles.mjs`、`coach-copilot.mjs`、`types.ts`、`profile-panel.tsx`、`coach-overview.tsx`、`app.tsx`、`style.css`、`Dockerfile`、`verify-profile-pain.mjs`、`verify-all.mjs`

## 3. 验收标准（Definition of Done）

- [x] `npm run typecheck` 与 `npm run build` 通过
- [x] SQLite / PostgreSQL 迁移与 `Dockerfile` 同步（`verify-phase0.mjs` 通过）
- [x] `verify-profile-pain.mjs` 通过（档案编辑、权限隔离 403、课后疼痛标记与 `localStorage` 恢复、≥4 分看板预警、训练记忆伤病候选、副驾驶脱敏摘要）
- [x] 移动端 390px 无横向溢出

## 4. 交接记录
- **实现摘要**：新增 `profile-pain.mjs` 与 `profile-panel.tsx`，扩展 SQLite/PG `students.profile` 与 `feedback.pain_flags`，打通教练体征/伤病档案、学员端课后部位+1–10 疼痛标记、今日总览 ≥4 分疼痛预警，以及训练记忆/AI 周编排/周期 AI/副驾驶脱敏避伤。
