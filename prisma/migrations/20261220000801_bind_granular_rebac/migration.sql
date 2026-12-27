BEGIN;
-- AlterTable
ALTER TABLE "docusend_papermaker_core_f07_state_f07" ADD COLUMN     "roomId" TEXT;

-- CreateIndex
CREATE INDEX "docusend_papermaker_core_f07_state_f07_team_id_roomId_idx" ON "docusend_papermaker_core_f07_state_f07"("team_id", "roomId");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_core_f07_state_f07" ADD CONSTRAINT "docusend_papermaker_core_f07_state_f07_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
