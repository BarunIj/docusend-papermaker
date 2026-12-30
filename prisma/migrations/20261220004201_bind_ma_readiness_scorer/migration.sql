BEGIN;
-- AlterTable
ALTER TABLE "docusend_papermaker_ma_readiness_scores_f42" ADD COLUMN     "roomId" TEXT;

-- CreateIndex
CREATE INDEX "docusend_papermaker_ma_readiness_scores_f42_team_id_roomId_idx" ON "docusend_papermaker_ma_readiness_scores_f42"("team_id", "roomId");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_ma_readiness_scores_f42" ADD CONSTRAINT "docusend_papermaker_ma_readiness_scores_f42_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
