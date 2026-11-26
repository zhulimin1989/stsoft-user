-- Owned scratch DB: 33 historical migrations, before the EAC foundation. Never run against business data.
DO $$ BEGIN
 IF current_database() <> 'eac_user_upgrade_test' THEN RAISE EXCEPTION 'owned upgrade database required'; END IF;
 IF to_regclass('public.enterprise_admin_creation_requests') IS NOT NULL THEN RAISE EXCEPTION 'baseline is not pre-EAC'; END IF;
 IF (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL) <> 33 THEN RAISE EXCEPTION 'expected 33 historical migrations'; END IF;
END $$;
INSERT INTO users(id,password,nickname,updated_at) VALUES ('upgrade-user','owned-unused','历史用户','2026-01-01');
INSERT INTO tenants(id,name,slug,type,owner_user_id,updated_at) VALUES ('upgrade-personal','原个人主区','personal-upgrade-user','personal','upgrade-user','2026-01-01');
INSERT INTO tenant_members(id,tenant_id,user_id,role,updated_at) VALUES ('upgrade-member','upgrade-personal','upgrade-user','owner','2026-01-01');
UPDATE users SET current_tenant_id='upgrade-personal' WHERE id='upgrade-user';
INSERT INTO user_verifications(id,user_id,type,status,enterprise_name,uscc,updated_at) VALUES ('upgrade-ver','upgrade-user','ENTERPRISE','VERIFIED','旧企业','91310000AAAAAAAAAA','2026-01-01');
INSERT INTO enterprise_onboarding_applications(id,application_no,user_id,verification_id,review_status,payment_amount,payment_reference,updated_at) VALUES ('upgrade-app','EVR-UPGRADE','upgrade-user','upgrade-ver','AWAITING_PAYMENT',0.12,'owned-history','2026-01-01');
INSERT INTO enterprise_account_provisionings(id,user_id,verification_id,status,attempts,updated_at) VALUES ('upgrade-prov','upgrade-user','upgrade-ver','PENDING',3,'2026-01-01');
INSERT INTO onboarding_provisioning_outbox(id,user_id,step,source,idempotency_key,payload,status,attempts,max_attempts,updated_at) VALUES ('upgrade-job','upgrade-user','enterprise_account_provision','enterprise_verification','ent-prov:upgrade-ver','{"verificationId":"upgrade-ver","userId":"upgrade-user"}','FAILED',3,7,'2026-01-01');
CREATE TABLE eac_upgrade_baseline(name text PRIMARY KEY,data jsonb NOT NULL);
INSERT INTO eac_upgrade_baseline SELECT 'user',to_jsonb(u) FROM users u WHERE id='upgrade-user';
INSERT INTO eac_upgrade_baseline SELECT 'tenant',to_jsonb(t) FROM tenants t WHERE id='upgrade-personal';
INSERT INTO eac_upgrade_baseline SELECT 'verification',to_jsonb(v) FROM user_verifications v WHERE id='upgrade-ver';
INSERT INTO eac_upgrade_baseline SELECT 'application',to_jsonb(a) FROM enterprise_onboarding_applications a WHERE id='upgrade-app';
INSERT INTO eac_upgrade_baseline SELECT 'provisioning',to_jsonb(p) FROM enterprise_account_provisionings p WHERE id='upgrade-prov';
INSERT INTO eac_upgrade_baseline SELECT 'job',to_jsonb(j) FROM onboarding_provisioning_outbox j WHERE id='upgrade-job';
SELECT name,data FROM eac_upgrade_baseline ORDER BY name;
