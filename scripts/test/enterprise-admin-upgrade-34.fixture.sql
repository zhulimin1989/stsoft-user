-- Existing READY upload / pre-dedup event, after foundation but before lease/audit columns.
DO $$ BEGIN IF current_database()<>'eac_user_upgrade_test' OR (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL)<>34 THEN RAISE EXCEPTION 'owned foundation stage required'; END IF; END $$;
INSERT INTO enterprise_admin_upload_sessions(id,uploader_admin_id,expires_at) VALUES ('upgrade-session','upgrade-operator','2030-01-01');
INSERT INTO enterprise_admin_license_uploads(id,session_id,object_key,sha256,content_type,size,original_filename,status,uploaded_at,updated_at) VALUES ('upgrade-upload','upgrade-session','owned-history/license.png',repeat('a',64),'image/png',8,'old.png','READY','2026-01-01','2026-01-01');
INSERT INTO enterprise_admin_creation_events(id,operator_id,correlation_id,action,detail) VALUES ('upgrade-event','upgrade-operator','upgrade-correlation','UPLOAD_READY','{"uploadId":"upgrade-upload"}');
INSERT INTO eac_upgrade_baseline SELECT 'upload',to_jsonb(u) FROM enterprise_admin_license_uploads u WHERE id='upgrade-upload';
INSERT INTO eac_upgrade_baseline SELECT 'event',to_jsonb(e) FROM enterprise_admin_creation_events e WHERE id='upgrade-event';
