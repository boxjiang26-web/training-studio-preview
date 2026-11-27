# 产品与技术演进路线图（Roadmap）

> 已按 2026-11-24 `/grill-me` 访谈共识完成 **Phase 0 ~ Phase 3 全部软件研发阶段**（`TASK-001` ~ `TASK-010`），当前全量 **15 套隔离自动化回归** 100% 通过。

## Phase 0：止血与地基整理（已完成 ✅）

- [x] `TASK-001` 修复 `Dockerfile` 漏拷、`db-postgres.mjs` 并发竞态、`cycle-review.mjs` `rev=1` 统计漏单；抽离 `server-core.mjs` + 双库适配层，补索引与静态资源 gzip/ETag 缓存；格式化前端组件并建立 `tsconfig.json` 与 `npm run verify:all`

## Phase 1：专业力量训练闭环与 AI 编排升级（已完成 ✅）

- [x] `TASK-002` 自定义动作库 + 结构化专业力量处方 + 逐组实际重量/次数 + 总容量与 Epley 1RM
- [x] `TASK-003` 多周训练周期力量处方升级（支持自定义动作与按负重比例 `scaleTarget: 'load'` 递进）
- [x] `TASK-004` 个人训练报告与周期复盘容量/1RM 趋势（含 PDF 趋势图与周容量变化百分比）
- [x] `TASK-005` 基础管理 CRUD 补全（学员改名/软归档恢复、团队与模板编辑/删除、测评单条修正/删除、周期删除）
- [x] `TASK-006` AI 编排智能检索与结构化输出升级（替换 `i % 17 === 0` 机械抽样，按目标/肌群/器械检索全部 648+自定义动作并输出结构化力量字段）

## Phase 2：教练桌面端 & 学员移动端 UI/UX 重构（已完成 ✅）

- [x] `TASK-007` 教练桌面双栏工作台（左侧固定档案侧栏 + 右侧今日总览看板与高 RPE 预警）+ 学员健身房单手模式（`±2.5` 快捷调重、联动 `restSec` 的底部悬浮组间倒计时条、`localStorage` 草稿防丢失）

## Phase 3：状态监控、可切换生产认证与 AI 副驾驶（软件能力全部完成 ✅）

- [x] `TASK-008` 晨起状态（Readiness：睡眠/精力/酸痛/状态 1–5 分）打卡与教练今日看板低状态预警联动
- [x] `TASK-009` 可切换生产级身份认证（默认无 `COACH_PASSWORD` 保持零摩擦模拟试验模式；配置 `COACH_PASSWORD` 后切换为单教练密码登录 `HttpOnly` Cookie + 7 天可重置学员邀请链接 + 一键踢下线）
- [x] `TASK-010` 受控工具调用型体育 AI 副驾驶（Coach Copilot：查档案/检索动作/写草稿/加待审记忆，坚守姓名脱敏与“只写草稿、绝不直接发布”护栏）
- [ ] **可选运维项（按实际对外上线时机择机执行）**：迁移至长期持久化 PostgreSQL 服务与自有动作媒体对象存储（替代 Render 30 天免费库与第三方视频外链）

## Phase 4：ReadyNex 闭环深化、AI 底座加固与 DeepSeek 虚拟学员沙盒（已完成 ✅）

> 基于 2026-11-27 `/grill-me` 对齐共识：面向“1 位真实教练 + DeepSeek 虚拟学员团夜间自动化/日常交互模拟”，对标 ReadyNex 核心体验。

- [x] `TASK-011` AI 模型配置与底座加固（`ai-config.mjs` 环境变量化 `DEEPSEEK_MODEL` / `DEEPSEEK_BASE_URL`、本地 `.env` 自动加载、副驾驶明示真实模型/降级状态、归档学员访问拦截与未读过滤、SQLite 开启 `PRAGMA foreign_keys = ON`、抽取跨浏览器 Playwright 启动器 `test-browser.mjs` 兼容 Chrome/Edge）
- [x] `TASK-012` 学员结构化档案 & 课后疼痛/伤病部位标记（扩展 `students.profile` 基础体征/目标/伤病标签与 `feedback.pain_flags` 部位多选+1–10 疼痛分；疼痛 ≥4 分联动今日总览预警，脱敏注入训练记忆、AI 周/周期编排与副驾驶做避伤参考）
- [x] `TASK-013` DeepSeek 虚拟学员双入口沙盒（同库 `is_simulated` 打标隔离 + 一键清场、7 名差异化典型人设与混合驱动引擎、教练工作台交互沙盒面板 + 支持夜间无人值守 harness 的 `simulate-athletes.mjs` CLI 与 JSON 摘要报告）

## Phase 5（后续候选规划）

- [ ] 教练排课效率升级（动作拖拽排序、复制历史日/模板导入单日草稿、动作库连续多选、清空未发布草稿、`%1RM` 自动换算建议重量与上次成绩行内参考）
- [ ] 学员端成长看板与计时体验（对标 ReadyNex：累计场次、连续打卡 streak、个人 PR 榜、按秒动作计时器）
- [ ] 前端首屏拆包优化（`/api/catalog` 按需加载 + `jspdf` 懒加载）与数据一键备份/恢复
