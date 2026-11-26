# API Key provisioning migration

Date: 2026-06-10

This release changes API Key creation from inline billing mirroring to a local
provisioning state machine.

## Schema changes

`api_keys` gains:

- `provisioning_status`
- `provisioning_error`
- `billing_mirrored_at`
- `activated_at`

New table:

- `api_key_provisioning_outbox`

The migration backfills existing rows:

- active, not deleted keys -> `ACTIVE`
- inactive, not deleted keys -> `SUSPENDED`
- deleted keys -> `REVOKED`

## Deploy order

1. Deploy billing first, including the API Key mirror lifecycle migration.
2. Deploy user-api migration.
3. Deploy user-api code with `API_KEY_PROVISIONING_WORKER_ENABLED=true`.
4. Enable `API_KEY_PROVISIONING_WORKER_ENABLED=true` after the billing mirror
   endpoints are reachable.

## Manual checks

Before deploy:

```sql
SELECT id, is_active, deleted_at
FROM api_keys
WHERE deleted_at IS NULL
ORDER BY created_at DESC
LIMIT 20;
```

After migration:

```sql
SELECT provisioning_status, COUNT(*)
FROM api_keys
GROUP BY provisioning_status
ORDER BY provisioning_status;

SELECT status, COUNT(*)
FROM api_key_provisioning_outbox
GROUP BY status
ORDER BY status;
```

Existing keys are not re-provisioned automatically by this migration because
they are backfilled as already mirrored. New keys will be inserted as
`PROVISIONING`, then activated by the outbox worker after billing accepts the
mirror request and downstream provisioning is accepted.

## 2026-06-11 sequence hardening

`api_keys` now also stores:

- `provisioning_sequence`
- `billing_provisioned_sequence`

`api_key_provisioning_outbox` now also stores:

- `sequence`
- `claimed_by`

Migration behavior:

- Existing outbox rows are assigned per-key sequence values by `created_at`.
- Each API Key's `provisioning_sequence` is backfilled to the latest outbox
  sequence for that key.
- Already active/suspended/revoked keys without pending outbox rows keep
  sequence `0` and are treated as already mirrored.

Operational check after deploy:

```sql
SELECT id, provisioning_status, provisioning_sequence, billing_provisioned_sequence
FROM api_keys
WHERE deleted_at IS NULL
ORDER BY created_at DESC
LIMIT 20;

SELECT api_key_id, sequence, status, attempts, locked_at, claimed_by
FROM api_key_provisioning_outbox
ORDER BY api_key_id, sequence;
```

If an environment already ran the removed user-side admin baseline migration,
drop those admin-owned tables from the user database after confirming admin now
uses its own database:

```sql
DROP TABLE IF EXISTS
  admin_activity_logs,
  admin_members,
  admin_roles,
  alerts
CASCADE;
```
