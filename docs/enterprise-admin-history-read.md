# EAC18 只读历史与认证快照补充

2026-10-08。新增内部 `GET enterprise-admin-creations/:requestId/history`，沿用 admin-api专用token/版本/可信管理员签名及review。没有新增公共User路由、业务writer、模型/迁移、资金或修复逻辑。

limit默认20最大100；beforeId UUID/beforeAt ISO成对，operationId可选UUID；严格字段。READ ONLY REPEATABLE READ先确认原ADMIN_ASSISTED request，再读取事件。requestId关联，或requestId为空但原createdByAdminId和原创建键SHA256相同的可信失败，才属于本段scope。其它运营/无可信关联事件不混入。

按createdAt/id降序、limit+1游标；返回必要动作/时间/运营ID/安全操作UUID/白名单码、状态及尝试次数，没有原始detail、phone、HMAC/key摘要、payload、对象key、租约或服务context。未知动作/码归为UNKNOWN/STATE_CONFLICT。成功读取没有写入，不读Billing或对象；失败沿原RECORD_READ_REJECTED审计，不扩大读取者权限。

真实数据库通过SELECT-only角色调用生产history服务，写入被数据库拒绝；真实签名HTTP另验证跨review、manage/伪造上下文拒绝、关闭新建/Billing故障可读、分页/范围/原资源不变。见需求第九批执行记录。

旧getLocalStatusForAdmin最小附加nullable creationSource/paymentMode及由原申请admin_offline表示的ADMIN_OFFLINE。源数据来自原申请，历史null保留，认证/付款/购买规则、释放排序、状态机均不改。Admin用Billing原verificationId识别正确快照及来源，不将受理Owner视为当前Owner。

其余成功闸门、retry/recover预算/动作幂等、迟到Worker、主体占用和文件消费继续EAC05-12原实现。没有生产操作、发布、UAT或正式EAC19/20验收。
