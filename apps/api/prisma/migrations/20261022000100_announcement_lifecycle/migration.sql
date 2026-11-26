BEGIN;
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "portal_announcements" ADD COLUMN     "revision" TEXT,
ADD COLUMN     "segment_id" TEXT;

-- CreateTable
CREATE TABLE "portal_announcement_deliveries" (
    "user_id" TEXT NOT NULL,
    "announcement_id" TEXT NOT NULL,
    "delivered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_announcement_deliveries_pkey" PRIMARY KEY ("user_id","announcement_id")
);

-- CreateTable
CREATE TABLE "portal_announcement_opens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "announcement_id" TEXT NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_announcement_opens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_announcement_sync_state" (
    "id" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "portal_announcement_sync_state_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "portal_announcement_deliveries_announcement_id_idx" ON "portal_announcement_deliveries"("announcement_id");

-- CreateIndex
CREATE INDEX "portal_announcement_opens_announcement_id_opened_at_idx" ON "portal_announcement_opens"("announcement_id", "opened_at");

-- AddForeignKey
ALTER TABLE "portal_announcement_deliveries" ADD CONSTRAINT "portal_announcement_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_announcement_deliveries" ADD CONSTRAINT "portal_announcement_deliveries_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "portal_announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_announcement_opens" ADD CONSTRAINT "portal_announcement_opens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_announcement_opens" ADD CONSTRAINT "portal_announcement_opens_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "portal_announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;


UPDATE "portal_announcements" SET "revision" = "id";
ALTER TABLE "portal_announcements" ALTER COLUMN "revision" SET NOT NULL;
ALTER TABLE "portal_announcements" ALTER COLUMN "revision" SET DEFAULT gen_random_uuid()::text;
UPDATE "portal_announcements" SET "type" = CASE WHEN "type" IN ('warning', 'maintenance', 'important') THEN 'important' ELSE 'normal' END;
UPDATE "portal_announcements" SET "target_audience" = 'plan' WHERE "target_audience" IN ('pro', 'max');
INSERT INTO "portal_announcement_deliveries" ("user_id", "announcement_id", "delivered_at")
SELECT "user_id", "announcement_id", "read_at" FROM "portal_announcement_reads" ON CONFLICT DO NOTHING;
INSERT INTO "portal_announcement_sync_state" ("id", "version") VALUES (1, 0);

COMMIT;
