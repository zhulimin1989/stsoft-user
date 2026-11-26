# Identity / Tenant Redesign

## Boundary

`User` is a natural person identity. It is not the billing owner and it is not a product-line owner.

`Tenant` is the account/team/workspace boundary. Product access, API keys, usage, billing, subscriptions, and policy sync should be scoped to `tenantId`.

Frontend copy can call it `Team` or `Workspace`; backend APIs and events should use `tenant`.

## Core Model

- `users`: login identity, Auth0/email/phone profile, personal preferences.
- `tenants`: resource and billing owner. Types: `personal`, `team`, `enterprise`.
- `tenant_members`: membership from user to tenant. Roles: `owner`, `admin`, `member`, `billing_admin`.
- `tenant_invites`: team invitation/audit record.
- `tenant_product_entitlements`: which product lines a tenant can use.
- `api_keys`: key belongs to `tenantId + productId`, with `userId` retained as creator/audit user.

## Runtime Context

Authenticated user requests should resolve:

```text
userId -> currentTenantId -> tenant membership -> product entitlement
```

The user console can pass `X-Tenant-Id` to operate a selected team. If the header is absent, the backend uses the user's stored `currentTenantId`, falling back to the user's personal tenant.

## Gateway Contract

Gateway-facing contracts should keep their shape but correct the meaning:

- `tenant_id`: real tenant/team id.
- `user_id`: creator or actor user id, for audit only.
- `product_id` / `product_slug`: product line.
- `api_key_id`: key id.

Gateway should continue to decide by key policy. It should not know how users join teams.

Publisher sync now sends `scope_attrs.tenant_id = ApiKey.tenantId` and `scope_attrs.user_id = ApiKey.userId`. Keys without a tenant binding are rejected/skipped instead of falling back to `userId`. See `/Users/shineli/ruidong/codesphere-billing/docs/publisher-gateway-tenant-contract-change.md` for the coworker-facing Publisher/Gateway change note.

## Rollout

The product has not launched, so the rollout should use the target tenant-scoped model directly instead of keeping a user-scoped compatibility layer.

- New product account records are scoped by `tenantId + productId`.
- `user_id` is kept as creator / actor / audit identity.
- `user_subscriptions` must not be unique by `userId + productId`; the same person can operate multiple tenants that subscribe to the same product.
- API keys, orders, usage, balance transactions, credit transactions, and subscription grants should all resolve the active tenant before writing.
- Publisher key metadata, key balance sync, and Gateway RequestEvent billing should use the same resolved `tenantId`.

See [多产品用户管理落地方案](./user-management-multiproduct-plan.md) for the admin information architecture and action semantics.
