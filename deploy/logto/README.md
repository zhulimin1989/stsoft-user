# Local Logto (domestic IdP)

Logto 是国内版 Authing 的替换用户池。用户门户仍发自己的 JWT，Studio / Plaza 继续走 SSO Broker。

## 启动

如果本机已经有 `logto-spike-app`（3001/3002），直接复用，不必再起一套。

否则：

```bash
pnpm logto:up          # docker compose：Logto :3001/:3002，Postgres :5434
pnpm logto:sms         # 本地短信收件箱 :8899，验证码打到终端
LOGTO_M2M_APP_SECRET=<m-default 的 secret> pnpm logto:bootstrap   # 创建 codesphere-user 应用、打开手机号+短信登录
```

`m-default` 是 Logto 自带的 admin 租户 M2M 应用，secret 在本地库里：

```bash
docker compose -f deploy/logto/docker-compose.yml exec postgres \
  psql -U logto -d logto -tAc "select secret from applications where id = 'm-default'"
```

把 `deploy/logto/.env.generated` 里的 `LOGTO_*` 写进 `apps/api/.env`，并设置：

```
PLATFORM_REGION=domestic
```

产品形态只看 `region`（国内/海外）。两边最终都走 Logto：国内集群配国内 Logto，海外集群配海外 Logto（可用无前缀 `LOGTO_*`，或 `LOGTO_DOMESTIC_*` / `LOGTO_OVERSEAS_*`）。国内固定使用 Logto，缺少配置会拒绝登录；海外 Auth0 保持原有流程。

管理控制台：http://localhost:3002  
短信验证码：`pnpm logto:sms` 的终端，或 `GET http://127.0.0.1:8899/inbox`

## 密码迁移

切到 Logto 后旧 Authing 密码不会导入。用户用密码登录时，若本地账号存在但 Logto 还没有密码，接口返回 `PASSWORD_MIGRATION_REQUIRED`，登录页打开「忘记密码」弹窗，用手机或邮箱验证码设新密码。

## 国内用户影子导入

不导入密码。从源库导出 `{ id, phone, email, nickname, authingSub }` 后：

```bash
pnpm logto:import -- --from-file deploy/logto/.import-source.json
pnpm logto:import -- --from-file deploy/logto/.import-source.json --apply --copy-local
```

`--apply` 写入本地 Logto，手机号格式为 `86` + 11 位，`customData.legacyUserId` 记下本地用户 id。`--copy-local` 把同一批用户插入本地 `users`，密码写成不可用占位，方便登录时按已验证手机号绑回原用户。重复执行会复用已有 Logto 用户。没有手机号也没有邮箱的账号跳过；只有邮箱的会计入报告，通过邮箱验证码恢复登录。

## test 43

本轮只部署北京 nprod（43.196.147.233）。Logto 使用本环境 RDS 的独立 `logto` 库，应用用户为 `logto_user`，具备 CREATEROLE；不使用本地 Docker 数据库。

- Helm：`aws-eks-raytone-k8s/nprod-aws-beijing/middleware/logto/`。
- App of Apps：`aws-eks-workload-apps/nprod-aws-beijing/apps/values/raytone.yaml` 的 `logto` 条目。
- 认证入口：`http://43.196.147.233:8094`；用户门户回调 `/auth-callback/logto`。
- 先启用网易企业邮 SMTP。短信连接器后续接阿里云，当前 `LOGTO_SMS_ENABLED=false`。
- 国内认证直接依赖 Logto，没有 Authing SDK、AUTH_IDP 回退或 Authing HTTP 路由。
- M2M 应用创建在 default 租户，授予 Management API 的 all 权限；令牌从认证端 `/oidc/token` 获取。
- `LOGTO_INTERNAL_ENDPOINT` 供后端在集群内调用 Management API；公开 Endpoint/App ID 与管理端下发配置同源。
- 历史 `authing` identity 只用于旧快照区域识别、迁移审计与已验证手机的 SSO 关联。

远程初始化必须显式提供 M2M 凭据、`LOGTO_SMTP_CONFIG_FILE`、`LOGTO_REDIRECT_URI`、`LOGTO_ENV_OUTPUT_FILE`；生成文件为 600 权限，不打印凭据。本地短信收件箱要显式设置 `LOGTO_LOCAL_SMS=true`。

## 账号安全与验证码用途

门户通过 Redis 保存验证码的用途、操作人和五分钟有效期，不保存验证码本身。Logto Generic 验证码在同一收件人下共享一个槽位，因此新发码会使旧用途失效；同一收件人的发码和校验使用分布式锁串行处理，跨用途、跨操作人和重复使用均被拒绝。Redis 未配置或不可用时不能发码/校验，不回退到无用途限制的验证。

公开忘记密码与已登录账号改密分别绑定匿名/已认证操作上下文。企业管理员转让使用单独的二次验证用途，不复用登录验证码。邮箱解绑与邮箱换绑也分别验证。

- 邮箱账号支持邮件验证码改密和注销；后端从已登录用户读取收件地址，不接受调用者自选注销/改密目标。
- 首次绑定手机号需要当前邮箱验证码和新手机验证码；手机换绑仍要求旧号和新号验证码。
- 短信未启用时，安全设置优先使用邮箱，并禁用手机绑定入口。
- 解绑邮箱前必须保留有效的手机号登录；短信未启用时还须有已设置的 Logto 密码。
- 初始化脚本重跑会同步既有应用的回调与退出地址，再生成后端配置。

离线回归：`pnpm test:logto-bootstrap`；该测试已纳入根 `pnpm test`，不会调用真实 Logto、SMTP 或 K8s。
