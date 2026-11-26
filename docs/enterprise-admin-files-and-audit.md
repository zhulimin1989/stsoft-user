# EAC07 / EAC08：运营执照与关键审计

2026-10-07。本地代码及隔离验证交付；没有完整代办受理、Admin代理/页面或生产发布。

## 内部入口与配置

沿用 `/api/internal/user/admin/enterprise-admin-creations`，本批增加 `POST upload-sessions`（严格空对象）、`POST upload-sessions/:sessionId/license`（单个 `file` multipart）、`GET upload-sessions/:sessionId/license/:uploadId/file`。统一 review 权限、admin-api caller/token、内部版本和签名上下文；上传会话属于签名运营，不属于客户 User。未选客户也能上传。

新会话/上传调用原 requireEnabled：RuntimeConfig domestic/authing、创建开关、共同保护 ENABLED/READY、独立密钥及 phone 能力就绪。默认不开启。私有文件读取继续验证 review 和会话归属，关闭新建后仍可读合法自有文件；CONSUMED 文件不因会话到期删除或失去查看资格。其他运营查看受理后的企业执照仍应走原认证文件权限入口，不能借临时会话读取别人的文件。

默认TTL24h、范围300..604800秒，DB expiresAt 是权威。锁后用 `clock_timestamp()`，不使用事务开始时的 now() 放行等锁期间过期的提交。大小、TTL 与 capabilities 共用配置函数。文件大小/存储身份为启动配置；改变大小需重启 parser，桶/前缀/根目录在存在持久化对象时不能随意切换。

共用 JPG/JPEG、PNG、PDF 扩展名/真实 magic/非空/字节上限/hash/安全文件名规则；新代办还要求声明 MIME 与真实类型一致。自助保持原声明 MIME 处理及异常类型/业务码，未改变核验付款审核。multipart严格拒绝多文件、文本/伪造身份字段、错字段名及不完整边界，文件内容中的非分隔 boundary 字节保留。

生产 main 与测试宿主复用 `registerEnterpriseMultipart`。文件路由显式 bodyLimit=max+1MiB，同时保留其他路由全局限制；实际 >4MiB 请求可上传。Fastify 对声明超限会在读 body 前关闭连接：能收到的HTTP响应是413/UPLOAD_INVALID；盲写超巨包的客户端也可能遇到连接重置，不能当作已经上传或受理。前端后续按 capabilities 预检，未知上传结果不建立企业。

私有GET返回真实二进制、正确类型与安全文件名，no-store、nosniff、CSP sandbox；不返回 objectKey、长期 URL 或存储凭据。读时核实对象大小/hash/magic，缺失或被替换返回 UPLOAD_UNAVAILABLE。

## 写入与清理状态

| 状态 | 写入/读取/消费 | 清理行为 |
| --- | --- | --- |
| UPLOADING | 先持久化预留元数据和write租约，再事务外put；不可读取/消费 | 仅会话过期且write租约失效可领取；活租约不会占候选批次 |
| READY | put完成后锁内确认未过期、原writeOwner/lease有效，再CAS及关键审计；可选择/读取 | 仅到期、没有request和原文件引用时领取 |
| CONSUMED | 同事务绑定request、正确User原文件元数据及认证执照快照、关键审计 | 永不清理，不按TTL删除 |
| CLEANUP_PENDING | 不可发布READY或消费；数据库cleanupOwner/lease领取执行权 | 外部delete后owner CAS写结果；失败保留脱敏错误、次数和下一重试时间 |
| DELETED | 保留可追踪元数据/删除墓碑，不可消费 | 按cleanupDueAt周期再删除；覆盖远端慢put在原进程消失后晚到，不能把一次delete当成不存在晚到对象的证明 |

多个READY文件可以存在于同会话，后续UI/受理明确选择uploadId；重新上传不自动删除旧文件。未选文件最终按会话到期清理，不误删已消费执照。

upload reserve及READY发布的审计分别跟对应状态同事务。对象put不在User事务内。put失败、READY元数据或审计失败，转CLEANUP_PENDING并尝试补偿；DB不可用时预留行/失效租约仍是恢复依据。失效writer不能复活READY；完成晚到put后补偿再次删除，若进程死亡则由DELETED墓碑复查收敛。

清理独立 `ENTERPRISE_ADMIN_CLEANUP_ENABLED=false`，开启后默认60s批次、最多50候选（领域接口上限100）。upload/cleanup租约默认120s，upload续约失效后不恢复；delete失败默认30s重试，DELETED默认1h复查。批次过滤活租约并按到期/旧更新时间处理。实例内不重叠，多实例按DB租约抢占；owner token CAS使旧执行者不能覆盖新结果。shutdown等待本实例owned run。

清理只能操作本功能严格的 `prefix/admin-pending/sessionId/uploadId/license.ext`，并拒绝任何request或EnterpriseVerificationFile引用。命名空间异常/旧引用转人工诊断，不能猜测后删除。所有对外错误/cleanupError为稳定码，没有原SDK/Prisma消息或key。远端IO始终在事务外。

## EAC09 消费调用约定

本批没有完整 POST 受理。未来调用者在同一User事务内持有原幂等/USCC/users/认证与claim锁，再按session -> upload顺序锁文件，重读资格/时间。可以先调用lockFile取得行锁；建立认证、申请、PENDING和request后，调用 `consumeWithTx(tx,trustedContext,requestId)`，再accepted审计与初次outbox（都在同事务）。

request必须先在这笔未提交事务内建立，因为消费接口验证其运营、owner、verification与文件/会话引用；它不会接受无关联的消费指令。临时request不对外可见，文件消费或审计失败整笔回滚。consume验证READY/未过期/无清理租约/正确运营与认证，在CAS后创建User-owned EnterpriseVerificationFile，并填认证license快照。不能在独立事务提交半条request，再事后调用此接口；没有网络/对象读写隐藏在消费事务。

EAC09仍负责完整Owner锁内复核、共同claim、业务幂等、来源和outbox入队；文件服务不替代这些前置。幂等重放在消费前识别原记录，不对已消费文件二次消费。

## 审计与隐私

EnterpriseAdminCreationEvent增加可空dedupKey/fingerprint；旧事件维持null且兼容旧writer，非空必须成对64hex。dedup领域键=`SHA256([v1,operatorType,operatorId,action,eventKey])`，内容fingerprint按白名单固定顺序计算。先读，缺记录时createMany/skipDuplicates并复读，真实并发重投都返回同一行；同领域键不同内容拒绝，不改旧证据。

HTTP attemptId由服务端生成，不采信body或普通x-request-id；correlationId采用验证后的签名请求UUID，非UUID变为摘要；未验证身份只记SYSTEM/null。回应X-Request-Id供Admin后续关联。查验失败/上传拒绝/文件读取拒绝和权限拒绝有独立最小尝试审计，没受理时requestId为空。多个真实尝试分别留痕，不与一次业务事件的重投混为一谈。

detail白名单为关联ID、USCC独立HMAC、source/method/paymentMode、phase、size/contentType。没有完整手机号、企业资料、执照内容、objectKey、签名/token、任意body或异常对象。审计idempotency_key存合法UUID摘要，业务request仍存原UUID。UserVerificationEvent中的自助/转让USER身份保持。

本批实际关键事件：UPLOAD_SESSION_CREATED、UPLOAD_RESERVED、UPLOAD_READY、UPLOAD_CONSUMED、CLEANUP_CLAIMED/DELETED/FAILED；拒绝类ACCESS/LOOKUP/CHECK/UPLOAD/LICENSE_READ/HTTP_REJECTED。provisioningStateWithTx为EAC10提供事务内权威状态审计与稳定transitionId去重，未接入旧worker；它不代替完整资源成功证明。acceptedWithTx只给未来受理调用，要求正确request、CONSUMED执照及可核实主体摘要，真实来源来自持久化request；没有线上“创建成功”事件或假打款、阿里云结论。

关键审计失败回滚对应业务变化，不宣称成功。对象已删除但结果审计失败会留租约中CLEANUP_PENDING，后续幂等删除恢复。前置拒绝审计DB不可用返回503/AUDIT_UNAVAILABLE，并输出无敏感值的可观察告警；不会声称拒绝证据已持久化。Admin通用日志没有参与此业务提交，不会决定User已提交事实。

ACCEPTED采用requestId作为稳定业务correlation，UPLOAD_CONSUMED同时持requestId及原HTTP correlation，形成与签名Admin请求的持久关联。未来Admin代理还应将返回的业务requestId与原活动日志关联；本批没有实现或验证该代理。

新命名空间的Pino只记静态路径模板，抹掉查询/任意路径值及非UUID请求ID，redact手机号与服务签名/token。Sentry错误/事务hook去除request资料、用户、breadcrumbs/extra、局部变量和span数据/描述，只保留静态路由、通用错误与trace标识。没有把普通遥测当作业务审计。

审计表只属于User域。本批没有外部审计列表端点、Admin直连库或敏感下载；未来EAC12/14读取必须经User review级内部接口，响应限白名单，不能复制原始异常或文件内容。

第七批补充：EAC14新增GET :requestId/license-file，仅review，按原request解析已有verification后复用原认证私读，no-store/nosniff/sandbox；不查Billing开通状态、不返回key/公共URL、不扩临时上传归属。Admin严格有界字节代理，整体约定见同版实现契约和Admin代理说明；此前未实现描述保留为第四批快照。

## 验证及发布前置

新35号迁移具备事务内5s lock_timeout，空库35个迁移和旧上传/审计夹具升级都实际验证；不修旧已应用迁移。PG独立连接与pg_stat_activity锁等待覆盖消费/清理两次序、双消费、双worker、过期等待和审计重投；真实DB trigger拒绝关键审计/元数据。文件put/read/delete在独占本地根实际运行；OSS/S3仅SDK契约替身，不是实网证明。

本批范围验证/首次失败和剩余基线见需求第四批记录。启用仍要求迁移先部署、共享持久存储身份/权限就绪、全部writer与密钥/历史回填就绪、独立清理开关与复查计划、后续整链路及UAT授权。没有生产数据操作或发布。
