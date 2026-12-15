# Bodywork V2 生产部署指南

建议先用独立域名、数据库和合成学员跑通预发布。以下示例将 Web 和 API 放在同一站点 `https://studio.example.com`。发布前替换所有示例域名和变量值。

仓库根目录的 `Dockerfile` 使用 Node.js 24 构建 Web，运行镜像包含 FFmpeg、服务端代码和静态资源，入口为 `node server/server-postgres.mjs`。容器监听 `0.0.0.0:4186`，业务数据保存在外部 PostgreSQL。小程序单独上传发布。

## 1. 服务端环境变量

在部署平台的密钥管理器或仅部署账号可读的环境文件中配置。密钥不进 Git、镜像、前端包或构建日志。

| 变量 | 生产值与用途 |
| --- | --- |
| `DATABASE_URL` | `postgresql://studio:ENCODED_PASSWORD@pg.internal:5432/studio`，用户名和密码中的特殊字符按 URI 编码 |
| `SUPERADMIN_USER` | 首次启动用独立且未被占用的平台账号名，与馆长、教练账号分离 |
| `SUPERADMIN_PASSWORD` | 首次启动用随机强密码。确认可登录后可移除这两个初始化变量并重新部署 |
| `WECHAT_APPID` | 与正式小程序一致的 AppID |
| `WECHAT_SECRET` | 对应 AppSecret，仅由服务端换取登录身份 |
| `ALLOW_DEV_MP_LOGIN` | 固定为 `0` |
| `CORS_ORIGIN` | 同源可省略。分离部署时填单个可信 Web 来源，如 `https://coach.example.com`，不带路径、末尾斜杠或通配符 |
| `PORT` | 默认 `4186`，与容器端口、反向代理和探针一致 |
| `HOST` | 镜像默认 `0.0.0.0` |
| `DATA_DIR` | 镜像默认 `/var/data/studio`，用于可重建的媒体缓存 |

**首次启动注意事项**。初始化代码会将同名普通账号提升为超管，已有超管不会因改变量而重置密码。首次上线先核对账号，再开放注册与建馆。Web 会话采用 HttpOnly、SameSite=Lax Cookie，跨站部署还需验证浏览器是否发送 Cookie，仅配置 CORS 不保证跨站登录。

**数据库连接注意事项**。为应用建立专用数据库和角色，允许在目标 schema 建表及执行业务读写，禁止使用集群超管。服务启动会执行建表语句。当前 `server/db-postgres.mjs` 对非本机连接默认开启 TLS，但设置了 `rejectUnauthorized: false`，未验证数据库服务器证书。限制为受控私网，核对数据库 TLS 支持。要求严格验签的生产环境应在上线前配置可信 CA 与主机名验证并实测。不要将 5432 暴露到公网。

## 2. 阿里云 ECS 或腾讯云 CVM

1. 选择中国内地实例和同地域的 RDS PostgreSQL 或 TencentDB for PostgreSQL，接入同一 VPC。数据库安全组仅允许应用私网地址访问实际数据库端口，启用自动备份并演练恢复。
2. 在接入商办理适用的 ICP 备案或接入备案，核对小程序备案和主体信息。按接入商要求配置 DNS，将业务域名解析到反向代理公网地址。参考[腾讯云备案资源要求](https://cloud.tencent.com/document/product/243/18908/)。
3. 安装 Docker Engine 和 Caddy 或 Nginx。安全组对外开放 80、443，管理入口限制为运维网段。将上表变量按每行一个 `KEY=value` 写入 `/etc/training-studio/production.env`，权限设为 `600`。
4. 在服务器仓库根目录构建带版本号的镜像，先仅绑定主机回环接口。

```sh
docker build -t training-studio:v2-001 .
docker run -d --name training-studio --restart unless-stopped \
  --env-file /etc/training-studio/production.env \
  -p 127.0.0.1:4186:4186 \
  -v studio-cache:/var/data/studio training-studio:v2-001
docker logs --tail 60 training-studio
curl -fsS http://127.0.0.1:4186/healthz
```

健康检查应返回 `ok`。启动失败先检查 DNS、数据库网络、TLS 和 schema 权限。该探针仅验证 HTTP 存活，上线还应执行一次需要读写数据库的完整流程。

### Caddy 方案

主机 Caddyfile 使用下列站点块，确认 DNS 和证书验证端口可达，校验配置后重载。详见 [Caddy 反向代理](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)。

```caddyfile
studio.example.com {
    reverse_proxy 127.0.0.1:4186
}
```

### Nginx 方案

提前签发证书并配置续期。将以下示例加入 HTTP 配置，替换证书路径，执行 `nginx -t` 后重载。代理覆盖外部传入的协议头，应用据此设置 Secure Cookie。

```nginx
server {
    listen 80;
    server_name studio.example.com;
    return 301 https://studio.example.com$request_uri;
}
server {
    listen 443 ssl;
    server_name studio.example.com;
    ssl_certificate /etc/nginx/tls/fullchain.pem;
    ssl_certificate_key /etc/nginx/tls/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:4186;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

## 3. 微信云托管 CloudRun

1. 在[微信云托管](https://cloud.weixin.qq.com/)关联正式小程序，分开创建预发布和生产环境。确认所选地域、账号与套餐支持访问目标 VPC，再创建 PostgreSQL 实例。此服务使用 PostgreSQL，不能直接换用平台的 MySQL 实例。
2. 在环境网络设置中授权与同地域腾讯云 VPC 互联。若使用 CloudBase 云托管入口，在服务设置中选择私有网络和可用子网，检查地址余量、路由与安全组。数据库白名单只放行托管服务对应的私网来源。使用数据库**内网域名和端口**填入 `DATABASE_URL`。参阅[内网互联配置](https://docs.cloudbase.net/run/deploy/networking/internal-link)。
3. 确认容器能通过 HTTPS 出访 `api.weixin.qq.com` 和所需媒体源。若流量经 VPC 出口，配置 NAT 网关、路由和 DNS。用预发布容器验证数据库连接及真实微信登录。参阅[公网出口说明](https://docs.cloudbase.net/run/deploy/networking/staticip)。
4. 新建服务，构建上下文选仓库根目录，Dockerfile 路径选 `Dockerfile`，保留镜像入口，注入第 1 节变量。监听端口填 `4186`，HTTP 健康检查路径填 `/healthz`。先发布单实例，检查日志，再按数据库连接预算配置最大实例数。避免依赖容器本地文件跨实例保存业务状态。
5. 将已备案自定义域名和 HTTPS 证书绑定到服务根路径，按控制台提示配置 DNS。当前 Web 与小程序均走公网 HTTPS 入口，小程序使用 `wx.request`。仅开放 `callContainer` 无法满足现有客户端。保留应用层 Cookie 与 Bearer 鉴权，检查网关能透传 Authorization、Cookie 与 Set-Cookie，并正确传递 HTTPS 协议头。
6. 新版本先用小比例流量验证登录、训练提交和战报，再放量。保留上一版本及数据库备份，回滚流量前核对 schema 兼容性。参阅[微信云托管说明](https://cloud.tencent.com/document/product/876/113602)。

## 4. 小程序发布

- 在微信公众平台小程序后台的开发管理、开发设置中配置服务器域名。将 `https://studio.example.com` 加入 request 合法域名，按实际使用将场馆 Logo、动作封面与视频所在 HTTPS 来源加入 downloadFile 合法域名，核对重定向后的域名和证书链。仅为已使用的接口开通域名。参阅[微信小程序网络说明](https://developers.weixin.qq.com/miniprogram/dev/framework/ability/network.html)。
- 在独立发布副本中修改 `miniprogram/project.config.json` 的 `appid` 与 `setting.urlCheck=true`，将 `miniprogram/utils/config.ts` 的 `DEFAULT_BASE` 设为生产 HTTPS 来源，不含 `/api`。发布包关闭本地开发入口，避免测试地址覆盖正式地址，清除设备上旧的 `studio.apiBase` 后重新登录。仓库中的游客配置用于本地回归。
- 配置小程序隐私保护指引，核对训练数据、姓名、相册保存等实际用途。用体验版真机验证授权拒绝、重新授权、系统深色模式、图片预览和分享后再提交审核。

## 5. 上线检查与回滚

- [ ] `curl -fsS https://studio.example.com/healthz` 返回 `ok`。HTTP 跳转到 HTTPS，浏览器无证书告警，登录 Cookie 含 Secure、HttpOnly 与 SameSite=Lax。
- [ ] 未登录访问 `/api/mp/me` 返回 401，开发登录被拒绝。用两个场馆的合成账号检查越权拦截、切馆和退出后会话失效。
- [ ] 用预发布账号走通建馆、绑定、发布、勾组、提交、查看 PR 和保存战报。确认导出不含疼痛说明和日志备注。
- [ ] 限制日志访问，不记录密码、令牌或学员个人资料。监控 5xx、数据库连接、磁盘和证书到期，留存可恢复备份。
- [ ] 容器升级前保留旧镜像标签与配置。在新端口启动候选版本，验证后切换代理。失败时切回旧端口或云托管旧版本。数据恢复先还原到独立库并核对，避免覆盖新写入。
