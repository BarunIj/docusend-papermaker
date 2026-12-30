BEGIN;
-- DropForeignKey
ALTER TABLE "docusend_papermaker_f02_page_dwell_events" DROP CONSTRAINT "docusend_papermaker_f02_page_dwell_events_sessionId_fkey";

-- AlterTable
ALTER TABLE "docusend_papermaker_core_f02_state_f02" ADD COLUMN     "roomId" TEXT;

-- CreateIndex
CREATE INDEX "docusend_papermaker_core_f02_state_f02_teamId_roomId_idx" ON "docusend_papermaker_core_f02_state_f02"("teamId", "roomId");

-- CreateIndex
CREATE UNIQUE INDEX "docusend_papermaker_core_f02_state_f02_teamId_id_key" ON "docusend_papermaker_core_f02_state_f02"("teamId", "id");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_core_f02_state_f02" ADD CONSTRAINT "docusend_papermaker_core_f02_state_f02_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f02_page_dwell_events" ADD CONSTRAINT "docusend_papermaker_f02_page_dwell_events_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f02_page_dwell_events" ADD CONSTRAINT "docusend_papermaker_f02_page_dwell_events_teamId_sessionId_fkey" FOREIGN KEY ("teamId", "sessionId") REFERENCES "docusend_papermaker_core_f02_state_f02"("teamId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;
COMMIT;
