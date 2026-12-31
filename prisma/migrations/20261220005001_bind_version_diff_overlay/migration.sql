BEGIN;
-- AlterTable
ALTER TABLE "docusend_papermaker_version_diff_overlays_f50" ADD COLUMN     "roomId" TEXT;

-- CreateIndex
CREATE INDEX "docusend_papermaker_version_diff_overlays_f50_team_id_roomI_idx" ON "docusend_papermaker_version_diff_overlays_f50"("team_id", "roomId");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_version_diff_overlays_f50" ADD CONSTRAINT "docusend_papermaker_version_diff_overlays_f50_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
