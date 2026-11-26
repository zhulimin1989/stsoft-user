BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "portal_announcements" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "target_audience" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL,
  "start_at" TIMESTAMP(3),
  "end_at" TIMESTAMP(3),
  "published_at" TIMESTAMP(3) NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "portal_announcements_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "portal_announcements_is_active_published_at_idx"
  ON "portal_announcements"("is_active", "published_at");

CREATE TABLE "portal_announcement_reads" (
  "user_id" TEXT NOT NULL,
  "announcement_id" TEXT NOT NULL,
  "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "portal_announcement_reads_pkey" PRIMARY KEY ("user_id", "announcement_id")
);

CREATE INDEX "portal_announcement_reads_user_id_read_at_idx"
  ON "portal_announcement_reads"("user_id", "read_at");

ALTER TABLE "portal_announcement_reads"
  ADD CONSTRAINT "portal_announcement_reads_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "portal_announcement_reads"
  ADD CONSTRAINT "portal_announcement_reads_announcement_id_fkey"
  FOREIGN KEY ("announcement_id") REFERENCES "portal_announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
