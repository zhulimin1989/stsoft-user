# 实名认证（阿里云二要素核验）配置指南

> 2026-06-10 起，实名（主体）认证的真实核验走**阿里云实人认证·信息核验**（服务端直调），
> 与登录身份源完全解耦（登录走 Authing / Auth0，实名走阿里云）。
> 本文档描述部署环境需要的全部配置、阿里云侧前置条件与验证方法。

## 架构概览

```
前端实名表单 ──POST /verification/submit──▶ VerificationService
                                              │
                                              ├─ REALNAME_FAKE_PASS=true（缺省）：fake 直通，仅限本地/联调
                                              │
                                              └─ REALNAME_FAKE_PASS=false：真实核验
                                                   ├─ 个人：阿里云 Id2MetaVerify（姓名+身份证号二要素）
                                                   └─ 企业：阿里云 EntElementVerifyV2（企业名+统一社会信用代码）
                                                        一致(BizCode=1) → 写 VERIFIED（仅存脱敏/主体字段）
                                                        不一致/查无/配置缺失 → 报错拒绝，不落库
```

- 前端模式由 `GET /auth/config` 下发的 `realnameMode: 'fake' | 'aliyun'` 决定（同一张表单，
  `aliyun` 模式额外要求勾选用户授权同意）。
- 身份证明文**只透传给阿里云**，不落库、不打日志；本地仅存脱敏字段（姓名留首字、证件号留前 4 后 4）。
- 真实模式下个人未配置 AK/SK、企业未配置 AK/SK 或 SceneCode 会**直接报错拒绝**，绝不静默放行。

## 环境变量（apps/api 服务端）

| 变量 | 必填 | 缺省值 | 说明 |
|------|------|--------|------|
| `REALNAME_FAKE_PASS` | 是 | `true` | **`false` = 真实核验**；`true`/缺省 = fake 直通（仅限本地/联调，严禁生产） |
| `ALIYUN_VERIFY_ACCESS_KEY_ID` | 真实模式必填 | — | 阿里云 RAM 用户 AccessKey ID |
| `ALIYUN_VERIFY_ACCESS_KEY_SECRET` | 真实模式必填 | — | 阿里云 RAM 用户 AccessKey Secret |
| `ALIYUN_VERIFY_ENDPOINT` | 否 | `cloudauth.aliyuncs.com` | 实人认证服务地址，一般无需改 |
| `ALIYUN_VERIFY_API_VERSION` | 否 | `2019-03-07` | OpenAPI 版本，一般无需改 |
| `ALIYUN_VERIFY_PERSONAL_ACTION` | 否 | `Id2MetaVerify` | 个人二要素核验 action，一般无需改 |
| `ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE` | 企业真实模式必填 | — | 企业二要素固定业务场景码，字母/数字/下划线，最长 32 位 |
| `ALIYUN_VERIFY_ENTERPRISE_ACTION` | 否 | `EntElementVerifyV2` | 企业二要素核验 action，一般无需改 |
| `ALIYUN_VERIFY_ENTERPRISE_API_VERSION` | 否 | `2022-11-25` | 企业二要素 OpenAPI 版本，一般无需改 |
| `ALIYUN_VERIFY_ENTERPRISE_ENDPOINT` | 否 | `cloudauth.aliyuncs.com` | 企业二要素服务地址，一般无需改 |

> AK/SK 真实值不入 git。来源：阿里云控制台 RAM 用户
> `raytone@1704097830365398.onaliyun.com` 的 AccessKey（创建时导出的凭证 CSV 已在
> `.gitignore` 排除，仅保留在本地/密码管理器）。

### 部署环境最小配置示例

```env
REALNAME_FAKE_PASS=false
ALIYUN_VERIFY_ACCESS_KEY_ID=<RAM 用户 AccessKey ID>
ALIYUN_VERIFY_ACCESS_KEY_SECRET=<RAM 用户 AccessKey Secret>
ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE=enterprise_verify_user_submit
```

## 阿里云侧前置条件（已完成，换账号/新环境时需重做）

1. **开通服务**：实人认证（Cloudauth）·信息核验，按量付费（二要素核验按次计费）。
2. **RAM 授权**：调用方 RAM 用户需具备 `yundun-cloudauth:Id2MetaVerify` 权限
   （挂 `AliyunYundunCloudAuthFullAccess` 或等价自定义策略）。
3. **API 契约**（代码默认值已对齐，列出备查）：
   - 请求（formData）：`ParamType=normal`、`UserName`（姓名明文）、`IdentifyNum`（身份证号明文）
   - 响应：`Code='200'` 且 `ResultObject.BizCode`：`1`=一致、`2`=不一致、`3`=查无记录
   - 仅 `BizCode=1` 视为通过；流控 100 QPS

## 数据库迁移

实名相关共三条迁移，部署时 `pnpm db:migrate:prod`（= `prisma migrate deploy`）正常执行即可：

- `20260608000000_add_user_verification`：建 `user_verifications` 表
- `20260610065651_drop_authing_verify_id`：删 Authing 遗留列
- `20260610080000_baseline_admin_console_tables`：补齐 7 张漂移表的 baseline，
  **全部语句幂等**（`IF NOT EXISTS` + 约束存在性守卫），表已存在的环境重放无副作用

## 部署后验证

1. 配置模式确认：

   ```bash
   curl -s https://<host>/api/auth/config | jq .data.realnameMode
   # 期望输出 "aliyun"；若是 "fake" 说明 REALNAME_FAKE_PASS 未生效
   ```

2. 负向冒烟（不消耗真实身份）：登录后提交一组虚构的姓名+身份证号，
   期望返回「实名核验未通过：填写信息与权威数据源不一致」（即阿里云 `BizCode=2/3`），
   说明 AK/SK、RAM 授权、参数全链路正常。
3. 正向验证：用真实一致的姓名+身份证号提交，期望通过并在「账户-认证信息」面板看到脱敏记录。

## 企业实名

企业实名使用阿里云 `EntElementVerifyV2` 做二要素核验：

- 固定参数：`InfoVerifyType=ENT_2META`、`UserAuthorization=1`
- 入参映射：`EntName=enterpriseName`、`LicenseNo=uscc`
- 返回映射：`Result.BizCode=1` 通过，`2` 不一致，`3` 未查得
- `SceneCode` 从 `ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE` 读取，是固定业务场景码，不是每次请求生成
- `MerchantBizId` / `MerchantUserId` 由服务端生成，满足阿里云“字母数字、最长 32 位”的限制

未配置 AK/SK 或 `ALIYUN_VERIFY_ENTERPRISE_SCENE_CODE` 时，企业实名会 fail-closed 返回
`enterprise_verify_not_configured`，不会自动 mock 通过。仅显式设置 `ENTERPRISE_VERIFY_MOCK=true`
时才允许本地/联调用 mock 结果。

## 相关代码

- `apps/api/src/verification/aliyun-verify.service.ts` — 阿里云 OpenAPI（tea-RPC）封装
- `apps/api/src/verification/aliyun-enterprise-verify.provider.ts` — 阿里云企业二要素 `EntElementVerifyV2` 封装
- `apps/api/src/verification/verification.service.ts` — `REALNAME_FAKE_PASS` 开关与提交流程
- `apps/api/src/auth/auth.controller.ts#getRuntimeConfig` — `realnameMode` 下发
- `apps/web/src/features/verification/` — 前端实名表单；`apps/web/src/features/account/pages/account.tsx` — 认证信息面板
