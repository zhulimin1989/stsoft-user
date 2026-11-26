DO $$ BEGIN
 IF current_database()<>'eac_user_upgrade_test' THEN RAISE EXCEPTION 'owned upgrade database required'; END IF;
 IF (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL)<>36 OR EXISTS(SELECT 1 FROM _prisma_migrations WHERE finished_at IS NULL) THEN RAISE EXCEPTION 'incomplete upgrade'; END IF;
 IF (SELECT count(*) FROM eac_upgrade_baseline)<>8 OR NOT EXISTS(SELECT 1 FROM enterprise_admin_license_uploads WHERE id='upgrade-upload') OR NOT EXISTS(SELECT 1 FROM enterprise_admin_creation_events WHERE id='upgrade-event') THEN RAISE EXCEPTION 'historical fixtures missing'; END IF;
 IF (SELECT to_jsonb(u) FROM users u WHERE id='upgrade-user')<>(SELECT data FROM eac_upgrade_baseline WHERE name='user') THEN RAISE EXCEPTION 'user mutated'; END IF;
 IF (SELECT to_jsonb(t) FROM tenants t WHERE id='upgrade-personal')<>(SELECT data FROM eac_upgrade_baseline WHERE name='tenant') THEN RAISE EXCEPTION 'personal tenant mutated'; END IF;
 IF (SELECT to_jsonb(v) FROM user_verifications v WHERE id='upgrade-ver')<>(SELECT data FROM eac_upgrade_baseline WHERE name='verification') THEN RAISE EXCEPTION 'verification mutated'; END IF;
 IF (SELECT to_jsonb(a)-'creation_source'-'payment_mode' FROM enterprise_onboarding_applications a WHERE id='upgrade-app')<>(SELECT data FROM eac_upgrade_baseline WHERE name='application') THEN RAISE EXCEPTION 'application mutated'; END IF;
 IF EXISTS(SELECT 1 FROM enterprise_onboarding_applications WHERE id='upgrade-app' AND (creation_source IS NOT NULL OR payment_mode IS NOT NULL)) THEN RAISE EXCEPTION 'history source fabricated'; END IF;
 IF (SELECT to_jsonb(p)-'completion_verified_at'-'completion_proof' FROM enterprise_account_provisionings p WHERE id='upgrade-prov')<>(SELECT data FROM eac_upgrade_baseline WHERE name='provisioning') THEN RAISE EXCEPTION 'provisioning mutated'; END IF;
 IF (SELECT to_jsonb(j) FROM onboarding_provisioning_outbox j WHERE id='upgrade-job')<>(SELECT data FROM eac_upgrade_baseline WHERE name='job') THEN RAISE EXCEPTION 'job budget/payload mutated'; END IF;
 IF (SELECT to_jsonb(u)-'write_owner'-'write_lease_until'-'cleanup_owner'-'cleanup_lease_until'-'cleanup_due_at' FROM enterprise_admin_license_uploads u WHERE id='upgrade-upload')<>(SELECT data FROM eac_upgrade_baseline WHERE name='upload') THEN RAISE EXCEPTION 'old upload mutated'; END IF;
 IF (SELECT to_jsonb(e)-'dedup_key'-'fingerprint' FROM enterprise_admin_creation_events e WHERE id='upgrade-event')<>(SELECT data FROM eac_upgrade_baseline WHERE name='event') THEN RAISE EXCEPTION 'old event mutated'; END IF;
 IF EXISTS(SELECT 1 FROM enterprise_account_provisionings WHERE id='upgrade-prov' AND (completion_verified_at IS NOT NULL OR completion_proof IS NOT NULL)) THEN RAISE EXCEPTION 'history completion fabricated'; END IF;
END $$;
-- Actual constraint rejection, not a mock Prisma error.
DO $$ BEGIN
 BEGIN UPDATE enterprise_admin_license_uploads SET write_owner='broken' WHERE id='upgrade-upload'; RAISE EXCEPTION 'lease pair accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE enterprise_admin_creation_events SET dedup_key=repeat('b',64) WHERE id='upgrade-event'; RAISE EXCEPTION 'audit pair accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN UPDATE enterprise_account_provisionings SET completion_verified_at=now(),completion_proof='{"accountId":"a","tenantId":"t","verificationId":"v"}' WHERE id='upgrade-prov'; RAISE EXCEPTION 'missing proof version accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
END $$;
SELECT 'upgrade_preserved_and_constraints_enforced' AS result;
SELECT count(*) AS finished_migrations FROM _prisma_migrations WHERE finished_at IS NOT NULL;
