# 工作区镜像路径按场景分裂

本地 Tenant 始终是成员关系的权威；Billing Service 通过 Workspace Mirror 得到计费侧工作区。个人 Tenant 首次创建用同步、尽力而为的 `mirrorWorkspace`（失败只记日志）；成员变更走 outbox；企业 Tenant 在 `runProvision` 内同步镜像，不走 TenantService 创建 outbox。三条路径并存，是为了让注册保持简单、企业开通与审核后的 `runProvision` 原子推进，代价是不能假设「凡工作区变更必入同一 outbox」。
