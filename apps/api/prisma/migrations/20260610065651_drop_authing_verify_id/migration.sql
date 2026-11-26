-- 清理 Authing 实名遗留：authing_verify_id 列及其索引（实名核验已改走阿里云二要素，
-- 该列只有已删除的 refreshFromAuthing 写入过，无存量数据价值）。
-- DropIndex
DROP INDEX "user_verifications_authing_verify_id_idx";

-- AlterTable
ALTER TABLE "user_verifications" DROP COLUMN "authing_verify_id";
