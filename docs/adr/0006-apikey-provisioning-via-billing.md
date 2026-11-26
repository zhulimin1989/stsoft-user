# 生产环境密钥激活由 billing 负责，不由 User API 写 Publisher

本地 ApiKey 从 provisioning 状态起步，经 outbox/镜像同步到 billing。生产环境中本进程不自行写入 Publisher/Gateway 密钥状态（`USER_LEGACY_PUBLISHER_SYNC_ENABLED=false`）；由 billing/运维完成运行时激活。若允许 User API 双写 Publisher，会与 billing 竞态，并破坏数据库与运行时的权属边界。
