# Bodywork · 训练工作台 V2.1

`training-studio` 面向多家训练场馆。Web 工作台供超管、馆长和教练使用，微信原生小程序供学员记录训练。两个客户端使用同一套 Node.js 24 API，每次读写都受当前场馆和用户身份约束。

## 从建馆到训练复盘

1. 超管开通场馆，初始化首位馆长。馆长维护 Logo、口号与默认周目标，管理教练和学员归属。
2. 教练为名下学员建档，发放 7 天有效的一次性六位绑定码。场馆内共享训练模板与自定义动作。
3. 在「日计划编排」或「多周训练周期」点「添加动作」，可按肌群、器械筛选并跨页多选。勾选顺序就是计划顺序。常用收藏和最近使用保存在当前浏览器，按场馆与教练账号区分。
4. 设置组数与每组目标，点「逐组设置」单独调整重量、次数或秒数、目标 RPE 和热身标记。自重动作可通过「负荷类型」添加负重。超级组和复合组优先与下一个未分组动作配对。递进、递减的具体重量由教练填写。
5. 日计划和周期周草稿自动保存，可返回继续修改。点「发布计划」或「确认发布本周」后学员才能看到新计划。整周发布遇冲突会全部回滚。
6. 学员在小程序「今日」点「开始训练」。完成一组后自动切到下一组，可从「动作目录」回看并修正。教练也可在已发布日计划下点「教练代记」，未绑定微信的学员同样可用。双方共享逐组进度，训练中只能原位替换未开始的动作，点「更新发布」生效。替换会清除原动作的重量，请核对新目标。
7. 学员手动提交反馈或教练点「确认代为结课」后，双方只能查看该课。教练未收到学员的全课 RPE 时可以留空。学员的日志和疼痛说明仅随本人手动结课提交。
8. 学员在「成果」查看表现趋势，课后可保存个人纪录战报。教练在「体能测评 → 录入测评」填写日期、项目、成绩和可选单位，在「历次测评」修正或删除。旧测评数据和周报导出保留。

## 从本机 V2 升级

先让训练中的学员完成同步。若旧服务仍在运行，双击「停止Bodywork工作台.bat」，再双击「启动Bodywork工作台.bat」。首次打开 V2 的 SQLite 库会在数据目录下的 `backups/` 生成升级前快照，再迁移反馈表。小程序需要重新编译，并连接同一套 V2.1 服务。已部署的 PostgreSQL 环境请先备份数据库，再更新服务。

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

全量验证创建并清理独立的 `.tmp-verify-*` 目录，使用合成数据和随机端口。11 个套件覆盖鉴权、隔离、训练不变量、统计与 PR、迁移、PostgreSQL 与 Docker 静态检查、双端执行进度、Web 交互、小程序训练流程、专注训练与档案同步及 Canvas 战报。Web 验证需要 Chrome、Edge 或 Playwright Chromium。微信编译器可通过 `WECHAT_COMPILER_DIR` 指向包含 `wcc.exe` 和 `wcsc.exe` 的目录。

更多设计见[架构说明](docs/architecture.md)与[路线图](docs/roadmap.md)。
