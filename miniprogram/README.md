# 练记学员端

在微信开发者工具中导入仓库下的 `miniprogram/` 目录，保留游客 AppID、TypeScript 编译插件和本地不校验域名设置。小程序目录无需安装 npm 依赖。

## 本地联调

在仓库根目录用 Node.js 24 和 PowerShell 启动独立开发实例。首次运行前先安装仓库依赖。请使用合成数据，开发登录仅在本地开启。

```powershell
$env:DATA_DIR = 'D:\training-studio-mp-dev'
$env:HOST = '127.0.0.1'
$env:PORT = '4186'
$env:ALLOW_DEV_MP_LOGIN = '1'
$env:SUPERADMIN_USER = 'local-admin'
$env:SUPERADMIN_PASSWORD = Read-Host '本地管理员密码' -MaskInput
npm.cmd start
```

1. 打开 `http://127.0.0.1:4186`，由超管建馆并创建馆长。用馆长或教练账号创建学员、发布训练日并生成绑定码。
2. 游客模式可跳过真实微信登录。展开「本地开发联调」，保留默认服务地址，输入 `dev:runner` 登录。同一标识对应同一测试账号。
3. 输入 6 位绑定码。也可在开发者工具里将启动页设为 `pages/login/index`，启动参数用 `scene=012345` 或 `code=012345`，将示例数字换成实际码。
4. 在「今日」打卡、勾选组次，切换页面后检查草稿恢复。提交后查看成果，在「我的」绑定其他场馆、切换档案或打开周期报告。

## 真机与维护

真机的 `127.0.0.1` 指向手机。调试时在登录页填写可访问的可信服务地址。上线前换为正式 AppID 和 HTTPS 服务地址，开启域名校验，配置请求与媒体域名，关闭开发登录。仅在服务端设置 `WECHAT_APPID` 和 `WECHAT_SECRET`。动作视频使用既有外链，循环 GIF 由服务端按需生成，依赖视频源及 FFmpeg。

在仓库根目录运行 `npm.cmd run typecheck`、`npm.cmd run build` 和 `npm.cmd run verify:all`。修改共享类型或计算逻辑后，用 `Copy-Item -LiteralPath shared/types.ts,shared/strength-calc.ts -Destination miniprogram/utils` 同步，回归会检查两端一致性。
