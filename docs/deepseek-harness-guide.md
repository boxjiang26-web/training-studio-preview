# DeepSeek Harness 夜间自动模拟与测试操作指南

本指南专为在另一台电脑上由 **DeepSeek Harness / 本地 Agent** 夜间无人值守运行 **「练记 · 训练工作台」** 的真实模型测试与虚拟学员模拟而编写。请严格按顺序执行，不要跳过检查，也不要违反安全红线。

---

## 一、安全红线与执行约束（必读）

1. **严禁泄露或提交密钥**：
   - `DEEPSEEK_API_KEY` 只能存放在项目根目录的 `.env` 或系统环境变量中（`.env*` 已被 `.gitignore` 忽略）。
   - **禁止**在日志、报告、聊天输出、代码或提交记录中打印 `DEEPSEEK_API_KEY` 明文。
2. **严禁破坏真实学员数据**：
   - 所有模拟学员在数据库中均标记 `is_simulated = 1`；禁止修改或删除 `is_simulated = 0` 的真实学员数据。
   - 清理模拟数据时**只能**使用 `node simulate-athletes.mjs --clear`（或 `npm.cmd run sim:clear`），禁止手工执行无条件 `DELETE`。
3. **不修改业务代码（除非用户明确授权修 Bug）**：
   - 夜间任务默认是「验证 + 模拟 + 出报告」；如发现真实 Bug，记录精确复现步骤、报错栈与涉及文件到次日晨报中，不要擅自改动核心业务逻辑或强行 `git push`。
4. **Windows PowerShell 命令约定**：
   - 如本机 PowerShell 执行策略拦截 `npm.ps1`，统一改用 `npm.cmd`（例如 `npm.cmd run build`）。

---

## 二、给 DeepSeek Harness 的直接启动指令（复制即用）

将下面这段指令直接发给你的 `deepseek harness` 即可按标准流程全自动执行：

```text
请先阅读项目根目录的 AGENTS.md 和 docs/deepseek-harness-guide.md，严格遵守其中的安全红线与执行步骤，在当前工作区完成今晚的自动化模拟与实测任务：
1. 执行 git pull origin main，运行 npm.cmd ci、npm.cmd run typecheck、npm.cmd run build。
2. 检查 .env 与 DeepSeek 可用性（不要打印密钥明文），运行 node simulate-athletes.mjs --status --json 确认 deepseek 已就绪且模型名正确。
3. 运行全量核心隔离回归（npm.cmd run verify:all），记录全部 17 套脚本的通过情况（若本机缺 ffmpeg 导致 verify-library.mjs 超时，请单独记录原因并确认其余 16 套均通过）。
4. 在本地数据目录执行 7 名虚拟学员的 3 周历史回填 + 过去 7 天（含今日，不写入未来日期）真实 DeepSeek 模拟推进，并生成 sim-report.json：
   node simulate-athletes.mjs --seed --step --weeks 3 --backfill-days 7 --json --report sim-report.json
5. 运行模拟教练与虚拟学员交互加测（见指南第四节 Step 4B），验证：
   - 疼痛 ≥4 分进入今日看板 painAlerts、并生成「伤病注意」训练记忆；
   - 教练向「苏晴」「沈川」「周默」发送消息后，再次 --step 能触发 DeepSeek 生成符合人设的中文回复；
   - 真实 DeepSeek 周编排或副驾驶能主动参考伤病禁忌并仅写入草稿、不直接发布。
6. 可选：运行 npm.cmd run verify:ai 验证真实 DeepSeek 编排与周期复盘回归。
7. 保留当前生成的模拟数据供教练明早直接打开 http://127.0.0.1:4186/ 体验（不要执行 --clear），最后输出一份结构化的《夜间模拟与测试晨报》（保存至 D 盘或项目根目录的 sim-morning-summary.md，不提交到 Git）。
```

---

## 三、前置环境准备（首次在该电脑运行）

1. **确认运行环境**：
   - Node.js 24（内置 `node:sqlite`）
   - Git
   - Chrome 或 Microsoft Edge（回归脚本通过 `test-browser.mjs` 自动检测 `chrome -> msedge -> bundled`）
   - 如需验证动作库 GIF 截取（`verify-library.mjs`），需安装完整版 `ffmpeg` 并加入 `PATH` 或设置 `FFMPEG_PATH`

2. **拉取最新代码并安装构建**：
   ```powershell
   git pull origin main
   npm.cmd ci
   npm.cmd run typecheck
   npm.cmd run build
   ```

3. **配置本地 `.env`（项目根目录，不会被 Git 追踪）**：
   ```env
   DEEPSEEK_API_KEY=sk-你的真实密钥
   DEEPSEEK_MODEL=deepseek-chat
   # 可选：若使用中转/自建兼容接口，取消下面注释
   # DEEPSEEK_BASE_URL=https://api.deepseek.com
   # 可选：若所用模型需要显式关闭思考模式，设为 1
   # DEEPSEEK_DISABLE_THINKING=0
   ```
   > 服务端（`server.mjs`）与模拟脚本（`simulate-athletes.mjs`）启动时均会自动读取 `.env`，无需每次手设环境变量。

---

## 四、标准夜间执行步骤（供 Harness 逐步调用）

### Step 1：健康检查与配置确认（不泄露密钥）

```powershell
node simulate-athletes.mjs --status --json
```

检查返回 JSON 中的 `results.status`：
- `aiConfigured` 必须为 `true`
- `aiModel` 应为 `deepseek-chat`（或你在 `.env` 指定的模型）
- 若 `aiConfigured` 为 `false`，立即停止外部模型测试并检查 `.env` 路径与变量名 `DEEPSEEK_API_KEY`。

### Step 2：运行隔离回归基线

```powershell
npm.cmd run verify:all
```

- `verify-all.mjs` 会自动在随机端口与临时 `.tmp-verify-*` 目录启动隔离实例，跑完 17 套回归后自动清理临时目录，**不会污染 `data/studio.sqlite`**。
- 若本机未装完整版 `ffmpeg`，仅 `verify-library.mjs` 的 GIF 生成会超时；此时可记录该环境缺失，并单独确认其余 16 套全部通过。

### Step 3：执行 DeepSeek 虚拟学员多日模拟（核心任务）

> 说明：`simulate-athletes.mjs` 会自动检测 `http://127.0.0.1:4186/healthz`。若本地服务已在运行则通过 HTTP API 调用；若未启动则直接安全读写 `DATA_DIR`（默认 `data/studio.sqlite`）。

执行 **3 周历史回填 + 过去 7 天（截至今日，不生成未来日期）真实 DeepSeek 驱动**：

```powershell
# 先预览本次将写入的日期范围（可选，不修改任何数据）
node simulate-athletes.mjs --seed --step --weeks 3 --backfill-days 7 --dry-run

# 正式执行
node simulate-athletes.mjs --seed --step --weeks 3 --backfill-days 7 --json --report sim-report.json
```

**参数说明**：
- `--seed`：幂等创建 7 名内置典型人设（`林燃`力量举进阶、`苏晴`右膝史篮球爆发、`周默`熬夜减脂上班族、`陈越`半马跑者、`顾晚`居家徒手新手、`沈川`高 RPE 狠人、`许知`肩颈康复），写入体征/伤病档案、「模拟测试团」及 3 周历史训练/反馈/疼痛/晨起状态/测评/初始留言，并为起始日预排示范课表。
- `--backfill-days 7`：回溯包含今日在内的最近 7 天（`today-6 .. today`），避免产生未来日期记录；若需从指定 `--day` 往后推进多天，仍可使用 `--days <N>`。
- `--dry-run`：仅输出本次计划执行的模式与目标日期区间，不写入数据库。
- `--password <密码>`：若服务端开启了 `COACH_PASSWORD` 认证，CLI 会自动读取 `.env` 中的 `COACH_PASSWORD`（或此参数）完成登录。
- `--report sim-report.json`：输出完整结构化统计（已被 `.gitignore` 忽略）。
- 如需离线零费用预演，只需追加 `--local-only`。

**检查 `sim-report.json` 关键验收指标**：
1. `results.seed.totalSimulated === 7`
2. `results.steps` 中至少首日 `engineMode === "live"` 且 `liveCallsSucceeded > 0`（若为 `"local"`，查看 `fallbackReason` 排查 Key / 网络 / 模型名）
3. `readinessLogged`、`workoutsLogged`、`painAlertsTriggered` 有合理分布，无异常报错中断

### Step 4：模拟教练互动闭环加测（含避伤与对话）

启动本地服务（若尚未启动）：
```powershell
Start-Process node -ArgumentList "server.mjs" -NoNewWindow
```
等待 `http://127.0.0.1:4186/healthz` 返回 `ok` 后，按以下闭环验证（可通过脚本调用本地 HTTP API）：

1. **教练回复虚拟学员消息 -> 验证 DeepSeek 角色化回复**：
   - 调用 `POST /api/trial`（`{}`）获取教练 `token`。
   - 调用 `GET /api/coach/sim/status` 获取 `苏晴`、`沈川`、`周默` 的 `id`。
   - 调用 `POST /api/messages/send` 分别给上述 3 人发送针对性教练建议（例如提醒苏晴保护右膝降低跳跃冲击、提醒沈川控制 RPE 不超 8.5、提醒周默早睡减负）。
   - 执行 `node simulate-athletes.mjs --step --json`（同一天重复运行对已完成训练幂等跳过，但会自动检测教练新消息并触发 DeepSeek 回复）。
   - 读取 `GET /api/messages/thread?student=<id>`，确认 3 位学员均已生成自然且贴合各自人设的中文回复。
2. **验证疼痛预警、训练记忆与 AI 避伤**：
   - 调用 `GET /api/coach/overview?day=<today>`：核对 `highRpeAlerts`、`lowReadinessAlerts`、`painAlerts`（尤其检查 `苏晴` 的右膝疼痛 ≥4 分预警与 `周默` 的低状态预警）。
   - 对 `苏晴` 调用 `POST /api/coach/memory/generate`：核对自动生成 `category === "伤病注意"` 的待审核候选，并接受该记忆。
   - 对 `苏晴` 调用 `POST /api/coach/copilot`（`localOnly: false`，指令例如：`查看该学员近期状态与右膝伤痛风险，为明天生成一套避开膝盖高冲击的恢复课草稿`）：
     - 确认返回 `modelMode === "live"`；
     - 确认返回 `toolTrace` 调用了 `get_student_summary`、`search_exercises`、`save_day_draft`；
     - 确认生成的草稿写入 `drafts` 且**未自动发布到 `plans`**，且回复中未泄露真实姓名、合理规避了高冲击跳深动作。

### Step 5（可选）：运行真实 DeepSeek 编排全量回归

```powershell
npm.cmd run verify:ai
```
> 注意：该命令会依次运行 17 套核心回归 + 5 套真实 DeepSeek 套件（`verify-ai`、`verify-memory`、`verify-cycle-ai`、`verify-cycle-review`、`verify-cycle-reports`），耗时会较长并产生少量 DeepSeek API 费用。如只想单独跑真实模型套件，可针对本地已启动服务（或隔离服务）逐个运行对应脚本。

---

## 五、次日晨报输出模板与清理命令

请 Harness 结束后输出一份简洁清晰的总结（可保存为本地 `sim-morning-summary.md`，勿提交 Git）：

1. **环境与回归状态**：`typecheck`、`build`、`verify:all` 通过率（列出任何失败脚本与报错）。
2. **DeepSeek 真实模拟统计**（摘自 `sim-report.json`）：
   - 使用模型名、真实调用成功次数、降级次数及原因（如有）
   - 7 名虚拟学员的打卡完成率、平均 RPE、触发的疼痛预警（人名 + 部位 + 分值）与低状态预警
3. **交互与 AI 避伤实测观察**：
   - 虚拟学员回复教练消息的真实感抽样（摘录 2–3 条对话）
   - AI 副驾驶 / AI 周计划针对伤病禁忌（如苏晴右膝）的选动作质量评价
4. **发现的产品/技术改进建议**：按优先级列出 3–5 条最值得下一阶段（Phase 5）优化的点。

### 次日教练体验与一键清场

- 教练早上打开 `http://127.0.0.1:4186/` 即可直接看到 7 名带 `[模拟]` 标签的虚拟学员、3 周训练历史、今日总览三类预警（高 RPE / 疼痛 / 低状态）及未读消息。
- 体验结束、准备接入真实学员前，点击页头「**虚拟学员沙盒 → 一键清空全部虚拟学员**」，或执行命令行：
  ```powershell
  npm.cmd run sim:clear
  ```
  该操作仅清理 `is_simulated = 1` 的虚拟学员及其关联记录，**不会影响任何真实学员**。

---

## 六、常见故障排查

| 现象 | 原因 | 处理方式 |
| :--- | :--- | :--- |
| `sim-report.json` 显示 `engineMode: "local"` | 未加载 `.env`、Key 无效、余额不足或模型名报错 | 查看 `fallbackReason`；确认 `.env` 在根目录、检查 `DEEPSEEK_MODEL=deepseek-chat` |
| PowerShell 报错无法加载 `npm.ps1` | Windows 执行策略拦截 | 改用 `npm.cmd`（如 `npm.cmd run build`） |
| `verify-library.mjs` 75 秒超时 | 本机未安装完整版 `ffmpeg`（缺 `h264`/`gif` 编解码器） | 安装完整版 `ffmpeg` 或配置 `FFMPEG_PATH`；不影响其余 16 套回归 |
| 浏览器测试报找不到 Chrome | 本机未装 Chrome | `test-browser.mjs` 会自动回退 Edge；也可显式设置 `$env:STUDIO_BROWSER_CHANNEL="msedge"` |
| `POST /api/coach/sim/*` 返回 `403` | 当前开启了 `COACH_PASSWORD` 生产认证 | 沙盒在生产模式默认关闭；确需开启请设 `ENABLE_SIMULATOR=1` |

---

## 七、三台电脑协作方案（开发机 + DeepSeek 主机 + 朋友教练端）

现阶段无需云服务器，采用 **「代码走 Git，数据只在家里主机留一份，朋友用异地组网直连浏览器」** 架构（严禁用网盘/Git 同步 `data/studio.sqlite` 文件，以免 WAL 模式多端写入损坏数据库）：

| 电脑角色 | 职责 | 日常操作 |
| :--- | :--- | :--- |
| **公司电脑（开发机）** | 写代码、跑隔离回归、推送 GitHub | 改完后 `npm.cmd run build` → `git push`（不共享测试库） |
| **家里电脑（唯一主机 + DeepSeek 机）** | 持有唯一 `data/studio.sqlite` 与 `.env`，对外提供工作台服务，夜间跑 DeepSeek 模拟 | 1. 收到更新时：`git pull origin main` → 双击 `停止练记工作台.bat` 再双击 `启动练记工作台.bat`（已默认监听 `0.0.0.0:4186`，拉代码不会覆盖 `.env` 和 `data/`）；<br>2. 电源设置改为「仅关闭屏幕、接通电源时永不休眠」；<br>3. 夜间跑 `node simulate-athletes.mjs --step --json` 推进虚拟学员。 |
| **朋友电脑（真实教练端）** | 体验教练工作台，与 DeepSeek 虚拟学员实时互动 | **不用装 Node、不用拉代码**：浏览器直接打开家里电脑的虚拟局域网地址（如 `http://100.x.y.z:4186/`）收藏为书签即可。 |

### 异地组网配置（0 元，推荐二选一）

1. **贝锐蒲公英（国内免翻墙、免费版支持 3 台设备）**：
   - 在家里电脑与朋友电脑分别安装蒲公英客户端，登录同一账号组建默认虚拟局域网。
   - 在蒲公英客户端查看家里电脑分配到的固定虚拟 IP（例如 `172.16.x.x`）。
   - 朋友直接访问 `http://<家里电脑虚拟IP>:4186/`（Windows 首次弹窗提示防火墙时，勾选允许「专用/公用网络」放行 Node.js 的 4186 端口）。
2. **Tailscale（P2P 直连加密、免费个人版支持多设备）**：
   - 在家里电脑与朋友电脑安装 Tailscale 并加入同一 Tailnet（或通过 Tailscale Share 共享家里主机）。
   - 朋友直接访问家里电脑的固定 `100.x.y.z` 地址：`http://100.x.y.z:4186/`（手机安装 Tailscale 后也能直接打开学员端页面体验）。

> **安全建议**：虽在私有虚拟局域网内，如仍希望加一道教练登录口令，可在家里电脑 `.env` 增加 `COACH_PASSWORD=强密码` 与 `ENABLE_SIMULATOR=1`；`simulate-athletes.mjs` 已原生支持读取 `.env` 中的 `COACH_PASSWORD` 自动登录，不会与网页端抢锁。
