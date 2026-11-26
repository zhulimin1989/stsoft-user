# User domain ownership migration

Date: 2026-06-10

This release removes legacy admin, billing, payment provider, publisher
topology, risk, campaign, referral, and reporting ownership from
`codesphere-user`. The user service remains responsible for identity, tenants,
tenant members, local API key metadata, API key provisioning outbox, and
user-facing tickets.

## Scope

Kept in the user database:

- `users`
- `user_identities`
- `tenants`
- `tenant_members`
- `tenant_invites`
- `team_members`
- `api_keys`
- `api_key_provisioning_outbox`
- `tickets`
- `ticket_messages`

Dropped from the user database:

- product, plan, subscription, entitlement, order, payment, balance, credit,
  token usage, model pricing, and channel tables
- admin roles, admin members, admin activity logs, audit logs, announcements,
  feature flags, system prompts, and system configs
- publisher sync job tables and gateway billing event tables
- campaign, discount, recharge tier, quota template, referral, risk, alert,
  user segment, conversation, and message tables

The concrete DDL is in
`apps/api/prisma/migrations/20260610000300_prune_user_domain_legacy_tables/migration.sql`.

## Before deploy

1. Take a production backup of the user database.
2. Confirm billing/admin production data that still matters has already been
   copied or recreated in the owning services.
3. Confirm API key rows have provisioning columns from the previous migration:

```sql
SELECT provisioning_status, COUNT(*)
FROM api_keys
GROUP BY provisioning_status
ORDER BY provisioning_status;
```

4. Export any tiny historical tables you still want to keep for manual archive:

```sql
COPY (
  SELECT *
  FROM orders
  ORDER BY created_at DESC
) TO STDOUT WITH CSV HEADER;
```

Repeat for any legacy table you personally want to preserve before the drop.

## Deploy order

1. Deploy billing/admin migrations first.
2. Deploy this user migration.
3. Deploy the user API code.
4. Keep user API configured only with its own `DATABASE_URL`, Redis, Auth/JWT,
   billing internal client URL/token, API key hashing secret, and integration
   webhook secrets.

## After migration checks

Verify the user-owned tables still have expected data:

```sql
SELECT COUNT(*) FROM users;
SELECT COUNT(*) FROM tenants;
SELECT COUNT(*) FROM tenant_members;
SELECT COUNT(*) FROM api_keys;
SELECT COUNT(*) FROM api_key_provisioning_outbox;
SELECT COUNT(*) FROM tickets;
```

Verify legacy ownership tables are gone:

```sql
SELECT to_regclass('public.products') AS products,
       to_regclass('public.plans') AS plans,
       to_regclass('public.orders') AS orders,
       to_regclass('public.token_usage') AS token_usage,
       to_regclass('public.channels') AS channels,
       to_regclass('public.admin_members') AS admin_members,
       to_regclass('public.publisher_sync_jobs') AS publisher_sync_jobs;
```

All returned values in the second query should be `NULL`.

## Rollback note

This migration intentionally drops legacy tables with `CASCADE`. Rollback means
restoring the user database backup or replaying the archived CSVs into an
explicit archive database. Do not rely on Prisma rollback for this step.
