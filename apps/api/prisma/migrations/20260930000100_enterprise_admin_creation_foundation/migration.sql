-- Additive foundation only. New intake remains disabled until shared writers,
-- historical claim backfill and end-to-end acceptance have been completed.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "enterprise_onboarding_applications" ADD COLUMN     "creation_source" TEXT,
ADD COLUMN     "payment_mode" TEXT;

-- CreateTable
CREATE TABLE "enterprise_admin_creation_requests" (
    "id" TEXT NOT NULL,
    "created_by_admin_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "fingerprint_version" INTEGER NOT NULL DEFAULT 1,
    "fingerprint" VARCHAR(64) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'ADMIN_ASSISTED',
    "verification_method" TEXT NOT NULL DEFAULT 'ADMIN_OFFLINE',
    "payment_mode" TEXT NOT NULL DEFAULT 'ADMIN_WAIVED',
    "owner_user_id" TEXT NOT NULL,
    "owner_phone_lookup_key" VARCHAR(64) NOT NULL,
    "owner_phone_masked" TEXT NOT NULL,
    "verification_id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "upload_session_id" TEXT NOT NULL,
    "license_upload_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enterprise_admin_creation_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_admin_upload_sessions" (
    "id" TEXT NOT NULL,
    "uploader_admin_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enterprise_admin_upload_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_admin_license_uploads" (
    "id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "object_key" TEXT NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "content_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "original_filename" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'UPLOADING',
    "uploaded_at" TIMESTAMP(3),
    "consumed_at" TIMESTAMP(3),
    "cleanup_attempts" INTEGER NOT NULL DEFAULT 0,
    "cleanup_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "enterprise_admin_license_uploads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_admin_creation_events" (
    "id" TEXT NOT NULL,
    "request_id" TEXT,
    "operator_type" TEXT NOT NULL DEFAULT 'ADMIN',
    "operator_id" TEXT,
    "correlation_id" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "action" TEXT NOT NULL,
    "error_code" TEXT,
    "detail" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enterprise_admin_creation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enterprise_subject_claims" (
    "uscc_key" VARCHAR(64) NOT NULL,
    "verification_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_at" TIMESTAMP(3),
    "release_reason" TEXT,

    CONSTRAINT "enterprise_subject_claims_pkey" PRIMARY KEY ("uscc_key")
);

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_creation_requests_verification_id_key" ON "enterprise_admin_creation_requests"("verification_id");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_creation_requests_application_id_key" ON "enterprise_admin_creation_requests"("application_id");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_creation_requests_license_upload_id_key" ON "enterprise_admin_creation_requests"("license_upload_id");

-- CreateIndex
CREATE INDEX "enterprise_admin_creation_requests_created_at_id_idx" ON "enterprise_admin_creation_requests"("created_at", "id");

-- CreateIndex
CREATE INDEX "enterprise_admin_creation_requests_owner_user_id_created_at_idx" ON "enterprise_admin_creation_requests"("owner_user_id", "created_at");

-- CreateIndex
CREATE INDEX "enterprise_admin_creation_requests_created_by_admin_id_crea_idx" ON "enterprise_admin_creation_requests"("created_by_admin_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_creation_requests_created_by_admin_id_idem_key" ON "enterprise_admin_creation_requests"("created_by_admin_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_creation_requests_application_id_verificat_key" ON "enterprise_admin_creation_requests"("application_id", "verification_id");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_creation_requests_license_upload_id_upload_key" ON "enterprise_admin_creation_requests"("license_upload_id", "upload_session_id");

-- CreateIndex
CREATE INDEX "enterprise_admin_upload_sessions_uploader_admin_id_created__idx" ON "enterprise_admin_upload_sessions"("uploader_admin_id", "created_at");

-- CreateIndex
CREATE INDEX "enterprise_admin_upload_sessions_expires_at_idx" ON "enterprise_admin_upload_sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_license_uploads_object_key_key" ON "enterprise_admin_license_uploads"("object_key");

-- CreateIndex
CREATE INDEX "enterprise_admin_license_uploads_session_id_status_idx" ON "enterprise_admin_license_uploads"("session_id", "status");

-- CreateIndex
CREATE INDEX "enterprise_admin_license_uploads_status_updated_at_idx" ON "enterprise_admin_license_uploads"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_admin_license_uploads_id_session_id_key" ON "enterprise_admin_license_uploads"("id", "session_id");

-- CreateIndex
CREATE INDEX "enterprise_admin_creation_events_request_id_created_at_idx" ON "enterprise_admin_creation_events"("request_id", "created_at");

-- CreateIndex
CREATE INDEX "enterprise_admin_creation_events_operator_id_idempotency_ke_idx" ON "enterprise_admin_creation_events"("operator_id", "idempotency_key", "created_at");

-- CreateIndex
CREATE INDEX "enterprise_admin_creation_events_correlation_id_idx" ON "enterprise_admin_creation_events"("correlation_id");

-- CreateIndex
CREATE INDEX "enterprise_subject_claims_verification_id_idx" ON "enterprise_subject_claims"("verification_id");

-- CreateIndex
CREATE INDEX "enterprise_subject_claims_user_id_released_at_idx" ON "enterprise_subject_claims"("user_id", "released_at");

-- CreateIndex
CREATE UNIQUE INDEX "enterprise_onboarding_applications_id_verification_id_key" ON "enterprise_onboarding_applications"("id", "verification_id");

-- AddForeignKey
ALTER TABLE "enterprise_admin_creation_requests" ADD CONSTRAINT "enterprise_admin_creation_requests_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_admin_creation_requests" ADD CONSTRAINT "enterprise_admin_creation_requests_verification_id_fkey" FOREIGN KEY ("verification_id") REFERENCES "user_verifications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_admin_creation_requests" ADD CONSTRAINT "enterprise_admin_creation_requests_application_id_verifica_fkey" FOREIGN KEY ("application_id", "verification_id") REFERENCES "enterprise_onboarding_applications"("id", "verification_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_admin_creation_requests" ADD CONSTRAINT "enterprise_admin_creation_requests_upload_session_id_fkey" FOREIGN KEY ("upload_session_id") REFERENCES "enterprise_admin_upload_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_admin_creation_requests" ADD CONSTRAINT "enterprise_admin_creation_requests_license_upload_id_uploa_fkey" FOREIGN KEY ("license_upload_id", "upload_session_id") REFERENCES "enterprise_admin_license_uploads"("id", "session_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_admin_license_uploads" ADD CONSTRAINT "enterprise_admin_license_uploads_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "enterprise_admin_upload_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_admin_creation_events" ADD CONSTRAINT "enterprise_admin_creation_events_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "enterprise_admin_creation_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_subject_claims" ADD CONSTRAINT "enterprise_subject_claims_verification_id_fkey" FOREIGN KEY ("verification_id") REFERENCES "user_verifications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enterprise_subject_claims" ADD CONSTRAINT "enterprise_subject_claims_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Constraints that Prisma cannot express. Nullable legacy application fields
-- remain untouched; accepted admin requests have explicit immutable provenance.
ALTER TABLE "enterprise_admin_creation_requests"
    ADD CONSTRAINT "enterprise_admin_request_fingerprint_ck"
        CHECK ("fingerprint_version" > 0 AND "fingerprint" ~ '^[0-9a-f]{64}$'
            AND "owner_phone_lookup_key" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "enterprise_admin_request_source_ck"
        CHECK ("source" = 'ADMIN_ASSISTED' AND "verification_method" = 'ADMIN_OFFLINE'
            AND "payment_mode" = 'ADMIN_WAIVED');

ALTER TABLE "enterprise_admin_upload_sessions"
    ADD CONSTRAINT "enterprise_admin_upload_session_expiry_ck"
        CHECK ("expires_at" > "created_at");

ALTER TABLE "enterprise_admin_license_uploads"
    ADD CONSTRAINT "enterprise_admin_upload_metadata_ck"
        CHECK ("size" > 0 AND "cleanup_attempts" >= 0 AND "sha256" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "enterprise_admin_upload_status_ck"
        CHECK ("status" IN ('UPLOADING', 'READY', 'CONSUMED', 'CLEANUP_PENDING', 'DELETED')),
    ADD CONSTRAINT "enterprise_admin_upload_consumption_ck"
        CHECK (("status" = 'CONSUMED') = ("consumed_at" IS NOT NULL)
            AND ("status" NOT IN ('READY', 'CONSUMED') OR "uploaded_at" IS NOT NULL));

ALTER TABLE "enterprise_admin_creation_events"
    ADD CONSTRAINT "enterprise_admin_event_operator_ck"
        CHECK ("operator_type" IN ('ADMIN', 'SYSTEM')
            AND ("operator_type" <> 'ADMIN' OR ("operator_id" IS NOT NULL AND "operator_id" <> '')));

ALTER TABLE "enterprise_subject_claims"
    ADD CONSTRAINT "enterprise_subject_claim_key_ck"
        CHECK ("uscc_key" ~ '^[0-9a-f]{64}$'),
    ADD CONSTRAINT "enterprise_subject_claim_release_ck"
        CHECK (("released_at" IS NULL AND "release_reason" IS NULL)
            OR ("released_at" IS NOT NULL AND "release_reason" IS NOT NULL AND "release_reason" <> ''));

COMMIT;
