# codesphere-user

Public user-facing repository.


This repo owns:
- `apps/web`: user portal frontend.
- `apps/api`: user API runtime, started with `node dist/main.js`.
- `packages/shared`: local shared contracts used by the frontend and API.

Runtime boundary:
- User frontend talks only to user API.
- User API proxies billing/payment calls to `BILLING_PORTAL_SERVICE_URL`.
- User API must not use `BILLING_DATABASE_URL`.
- User API owns only `DATABASE_URL` / `ruidong_console`.
- Production user-api keeps `USER_LEGACY_PUBLISHER_SYNC_ENABLED=false`; billing/ops services own gateway publisher writes.
- API Key creation is a provisioning state machine: user-api writes the local key as `PROVISIONING` plus `api_key_provisioning_outbox`; the worker calls billing provisioning, and only billing activates publisher keymeta/key_balance.
- Production env contract: `.env.production.example`.
- Production DB migration entry: `pnpm db:migrate:prod`.
- Safe production bootstrap entry: `pnpm db:bootstrap:prod`; it does not create test users, default passwords, channels, payment providers, or provider secrets.
- Cross-service ownership contract: `../codesphere-ops/docs/architecture/service-db-ownership.md`.

Common commands:

```bash
pnpm install
pnpm build
pnpm start:api
pnpm db:migrate:prod
pnpm db:bootstrap:prod
```

Local Logto (Authing 替换，国内版):

```bash
pnpm logto:up          # 若 3001/3002 已被 logto-spike-app 占用则跳过
pnpm logto:sms         # 短信验证码收件箱 :8899
pnpm logto:bootstrap   # 写入 deploy/logto/.env.generated
```

把生成的 `LOGTO_*` 配进 `apps/api/.env`，并设置 `PLATFORM_REGION=domestic`。国内/海外都走 Logto，只是不同集群。详见 `deploy/logto/README.md`。

Docker:

```bash
docker build -f Dockerfile.api -t codesphere-user-api .
docker build -f Dockerfile.web -t codesphere-user-web .
```
