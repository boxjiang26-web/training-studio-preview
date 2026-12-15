# Bodywork · 训练工作台 V2

`training-studio` 面向多家训练场馆。Web 工作台供超管、馆长和教练使用，微信原生小程序供学员记录训练。两个客户端使用同一套 Node.js 24 API，每次读写都受当前场馆和用户身份约束。

## 从建馆到训练复盘

1. 超管开通场馆，初始化首位馆长。馆长维护 Logo、口号与默认周目标，管理教练和学员归属。
2. 教练为名下学员建档，发放 7 天有效的一次性六位绑定码。场馆内共享训练模板与自定义动作。
3. 教练编辑日草稿、复用历史课程或安排多周周期。发布后生成独立快照，整周发布遇冲突会全部回滚，已有反馈的训练日保留原记录。
4. 学员登录小程序、绑定档案并选择场馆，在「今日」晨起打卡、逐组记录重量与次数、使用休息计时器，提交 RPE、训练备注和疼痛标记。
5. 学员在「成果」滑动查看容量、RPE、Epley 预估 1RM 和恢复趋势。课后可保存带场馆标识的个人纪录战报。教练可查看训练闭环、断练与状态预警，导入体能测评并复盘周期。

## 仓库结构

| 目录 | 职责 |
| --- | --- |
| `shared/` | TypeScript 领域类型、力量与周目标计算 |
| `server/` | HTTP 路由、登录会话、租户权限、统计、SQLite 与 PostgreSQL 适配、迁移工具 |
| `web-coach/` | React 19 + TypeScript 教练工作台，由 esbuild 打包 |
| `miniprogram/` | 微信原生 TypeScript、WXML、WXSS 与 Canvas 2D |
| `tests/` | 隔离数据下的接口、迁移、Web 交互与小程序回归 |

## 本地启动

使用 Node.js 24 与 PowerShell 7，在仓库根目录执行。为本次开发选择空的数据目录，使用合成学员资料。

```powershell
npm.cmd ci
$env:DATA_DIR = 'D:\training-studio-dev'
$env:HOST = '127.0.0.1'
$env:PORT = '4186'
$env:SUPERADMIN_USER = 'local-admin'
$env:SUPERADMIN_PASSWORD = Read-Host '首次初始化超管密码' -MaskInput
$env:ALLOW_DEV_MP_LOGIN = '1'
npm.cmd start
```

启动命令自动构建 Web，使用 `server/server.mjs` 打开 `DATA_DIR` 下的 `studio.sqlite`。在 [本机工作台](http://127.0.0.1:4186/) 登录，按上述流程建馆和发布训练。超管首次创建后，修改环境变量不会重置已有超管密码。开发登录只在本机联调开启。

用微信开发者工具导入 `miniprogram/`，按[学员端联调说明](miniprogram/README.md)绑定合成学员。线上镜像通过 `server/server-postgres.mjs` 连接 PostgreSQL，配置见[生产部署指南](docs/deployment.md)。

## V1 → V2 SQLite 迁移

先停写、保留源库及其完整备份，确认目标路径为新的独立文件。以下示例从旧库副本迁移。馆长账号与平台超管分开设置。

```powershell
$env:MIGRATION_ADMIN_PASSWORD = Read-Host '新馆长密码' -MaskInput
try {
  npm.cmd run migrate -- --source 'D:\legacy-copy\studio.sqlite' --target 'D:\training-studio-v2\studio.sqlite' --gym-name '青峰训练馆' --gym-slug 'qingfeng' --admin-user 'qingfeng-admin'
} finally {
  Remove-Item Env:MIGRATION_ADMIN_PASSWORD
}
```

工具先在源文件同级的 `backups/` 下生成 SQLite 快照，再建立场馆、馆长和业务数据。核对退出码、输出中的 `backupPath`、`counts` 与 `passwordResetRequired`。保留备份，将 `DATA_DIR` 指向目标目录后重启，抽查学员、已发布训练及反馈。此命令只迁移 SQLite，生产 PostgreSQL 的数据导入需另行演练。

## 验证

```powershell
npm.cmd run typecheck
npm.cmd run build
npm.cmd run verify:all
```

全量验证创建并清理独立的 `.tmp-verify-*` 目录，使用合成数据和随机端口。9 个套件覆盖鉴权、隔离、训练不变量、统计与 PR、迁移、PostgreSQL 与 Docker 静态检查、Web 交互、小程序训练流程及 Canvas 战报。Web 验证需要 Chrome、Edge 或 Playwright Chromium。微信编译器可通过 `WECHAT_COMPILER_DIR` 指向包含 `wcc.exe` 和 `wcsc.exe` 的目录。

更多设计见[架构说明](docs/architecture.md)与[路线图](docs/roadmap.md)。
