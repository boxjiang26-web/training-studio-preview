# 任务单：AI 模型配置修复、安全一致性加固与跨浏览器测试底座

- **任务编号**：`TASK-011`
- **对应阶段**：Phase 4
- **当前负责人（Agent）**：Antigravity
- **状态**：已完成

---

## 1. 目标与范围

- **要解决的问题**：
  1. `ai-week.mjs` 与 `coach-copilot.mjs` 硬编码 `model: 'deepseek-flash'` 且副驾驶失败时静默降级，不利于真实 `DEEPSEEK_API_KEY` 与不同模型配置。
  2. 本地启动不支持自动加载 `.env`（已被 `.gitignore` 忽略），跨设备跑 DeepSeek 配置成本高。
  3. 归档学员后原有 session 仍可调用部分学员接口、邀请码未清除，且看板未读消息统计未过滤归档学员；SQLite 未开启 `PRAGMA foreign_keys = ON`。
  4. 15 套 Playwright 回归脚本硬编码 `channel: 'chrome'`，在未安装 Chrome 但有 Edge 的 Windows 环境无法直接运行全量 `npm run verify:all`。
- **包含范围（In Scope）**：
  - 新增 `ai-config.mjs`：统一加载可选本地 `.env` 与读取 `DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`（默认 `deepseek-chat`）、`DEEPSEEK_BASE_URL`（默认 `https://api.deepseek.com`）。
  - 更新 `ai-week.mjs`、`coach-copilot.mjs`、`coach-copilot.tsx`：移除硬编码模型名，副驾驶响应返回 `modelMode`（`live` / `local`）、`modelName` 与 `fallbackReason` 并在界面显式呈现。
  - 更新 `server-core.mjs`、`coach-tools.mjs`、`messages.mjs`、`db-sqlite.mjs`：归档学员清除邀请码并阻止已归档学员会话访问业务接口、未读消息过滤归档学员、SQLite 开启 `PRAGMA foreign_keys = ON`。
  - 新增 `test-browser.mjs`：支持 `STUDIO_BROWSER_CHANNEL` 与 `chrome -> msedge -> bundled` 自动回退，全量接入现有 `verify-*.mjs`。
  - 同步更新 `Dockerfile` 的 `COPY` 清单。
- **不包含范围（Out of Scope）**：
  - 不改变多教练权限模型、不做前端大拆包（留待 Phase 5）。

## 2. 架构与接口契约

### 新增/修改模块
- `ai-config.mjs`：`loadLocalEnv(rootDir)`、`getDeepSeekConfig()`、`buildChatPayload(base)`
- `test-browser.mjs`：`launchTestBrowser(options)`
- `GET /api/me`：新增只读元信息 `ai: { configured, model }` 与 `sandboxEnabled`（绝不暴露密钥）
- `POST /api/coach/copilot`：响应新增 `modelMode`、`modelName`、`fallbackReason`

### 涉及文件
- `ai-config.mjs`、`server.mjs`、`server-postgres.mjs`、`server-core.mjs`、`db-sqlite.mjs`、`coach-tools.mjs`、`messages.mjs`、`ai-week.mjs`、`coach-copilot.mjs`、`coach-copilot.tsx`、`Dockerfile`、`test-browser.mjs`、`verify*.mjs`

## 3. 验收标准（Definition of Done）

- [x] `npm run typecheck` 与 `npm run build` 通过
- [x] `Dockerfile` 包含 `ai-config.mjs` 等所有传递依赖 `.mjs`（`verify-phase0.mjs` 通过）
- [x] 归档学员被拦截（403）且恢复档案后正常，未读消息不计入归档学员（`verify-profile-pain.mjs`、`verify-crud.mjs` 通过）
- [x] 16 套无 FFmpeg 依赖的核心回归在仅有 Edge 的 Windows 本机 100% 通过（`verify-library.mjs` 需系统完整版 `ffmpeg`）

## 4. 交接记录
- **实现摘要**：新增 `ai-config.mjs`、`test-browser.mjs`，改造 18 套 `verify-*.mjs` 脱离硬编码 Chrome；移除 `deepseek-flash` 硬编码并支持 `.env`、`DEEPSEEK_MODEL`、`DEEPSEEK_BASE_URL`；副驾驶显式呈现 `modelMode`/`fallbackReason`；归档学员拦截 403 并清除邀请码、未读消息过滤归档学员、SQLite 开启 `PRAGMA foreign_keys = ON`。
- **遗留说明**：本机未安装带 GIF 编码器的完整版 `ffmpeg`（`verify-library.mjs` GIF 生成依赖系统 `ffmpeg` 或 `FFMPEG_PATH`）。
