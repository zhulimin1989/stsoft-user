# EAC21/EAC22 本地回归与交付检查（2026-10-08）

需求目录 execution/第十一批记录、验收矩阵和 batch-11 保存实际命令、原失败、JSON、迁移和浏览器证据。没有生产数据、回填、UAT或发布。原生命周期、D01-D08、review/manage边界不变。

## 已证明的局部完整链路

新owned User宿主可选择加载实际VerificationController、TenantController、PaymentProxyController、JwtStrategy/JwtAuthGuard和TenantService；本地issuer/profile、外部二要素provider及Redis/Publisher/cache仍为替身，控制入口仅loopback scratch及固定测试token。不能将fixture注册称为实网IdP注册。

实际User HTTP执照→同意/二要素调用→AWAITING_PAYMENT→金额0.12/PENDING_REVIEW→Admin review批准→Billing建账故障→旧manage补救→原Worker完成。未付款批准/补救拒绝，manage无review不能批准、review不能旧补救；原申请/verification/claim/任务ID、payload/maxAttempts、tenant/account保留，Billing只一账户。驳回后合法同码重提复用，改码和缺同意不调用provider；不一致/未找到/不可用拒绝无半申请。

实际后台代办前后严格比较非零个人钱包、grant、积分、订阅/权益、个人Key、TokenPlan entitlement/Key/完成订单，以及已兑换优惠券250分/currentUses1。实际Portal的PlatformLayout/TenantProvider/TeamSwitcher在dev-only harness与真实JWT/HTTP下切个人→企业→个人，企业Owner从根建部门、部门不能继续建部门；实际邀请普通member后可访问、不能建部门，review选人仍允许该普通member。个人未实名购买HTTP403，企业service资格允许；真实User payment proxy进入下游后因测试Billing未装公开支付路由而502，未创建新订单。这不是实际支付/扣款或整站门户/IdP验收。

新legacy浏览器/HTTP6项及原代办浏览器17项通过。dev-only eac-owned-portal.html不进入生产构建；Vite USER_API_PROXY_TARGET仅覆盖开发代理，默认仍3000。普通日志/通知没有新生产功能；资产与持久行证明本地创建未重复赠额，真实通知平台/支付供应商副作用未验证。

## 全量及未关闭门槛

User API全量79文件1138通过1失败；原Contacts handler已存在但权限清单测试遗漏，补清单并保留精确权限/全方法断言后该组10通过。Tenant转让夹具缺findMany已按真实单根数据筛选补齐，37通过；多部门真PG转让原组继续通过。scanner新增USER_SUBJECT_AUDIT_DB_TEST_URL使用独立库，未跳用例。

User Web全量53文件281通过。三仓根build通过，Admin根typecheck通过；User根typecheck仍被旧20260917000100缺lock_timeout阻塞，独立API/Web类型检查通过，未改旧checksum或baseline。User空库36和历史33→34→36、8类旧行/CHECK与72条最终checksum复验通过。

Admin/Billing全量发现的失败及复验见需求矩阵，不能称根全量绿色。Billing原源码完整迁移仍因CRLF函数体指纹失败；LF-only副本保持全部SQL/guard后全历史通过仅为根因诊断，副本checksum不同，不能替代正式门槛。完整诊断库财务phase=EXPANDED，未激活V2_CONTRACT时实际拒绝企业建账，另有当前完整schema的13项合同失败证据；本批未启用财务合同或改资金迁移。

后续先收口EAC22阻塞及EAC19迁移/财务前提；全量/UAT放行未获结论，不直接推进生产。
