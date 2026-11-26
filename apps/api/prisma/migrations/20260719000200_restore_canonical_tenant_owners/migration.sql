-- The tenant row is authoritative for workspace ownership. A legacy pending
-- self-invite could previously overwrite the owner's membership with `member`
-- during login, making every workspace-scoped endpoint fail closed.
UPDATE tenant_members AS membership
SET role = 'owner',
    status = 'active',
    updated_at = CURRENT_TIMESTAMP
FROM tenants AS tenant
WHERE membership.tenant_id = tenant.id
  AND membership.user_id = tenant.owner_user_id
  AND tenant.status = 'active'
  AND tenant.deleted_at IS NULL
  AND (membership.role <> 'owner' OR membership.status <> 'active');

-- Neutralize any remaining legacy owner self-invites before the application
-- sees them. Accepted rows remain immutable audit evidence.
UPDATE tenant_invites AS invite
SET status = 'revoked'
FROM tenants AS tenant
JOIN users AS owner ON owner.id = tenant.owner_user_id
WHERE invite.tenant_id = tenant.id
  AND invite.status = 'pending'
  AND tenant.status = 'active'
  AND tenant.deleted_at IS NULL
  AND invite.invited_by_user_id = tenant.owner_user_id
  AND owner.email IS NOT NULL
  AND lower(invite.email) = lower(owner.email);
