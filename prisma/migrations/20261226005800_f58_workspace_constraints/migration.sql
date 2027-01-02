-- AlterTable
ALTER TABLE "docusend_papermaker_hash_chained_audit_f58" ADD COLUMN     "sequence" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "uq_f58_team_sequence" ON "docusend_papermaker_hash_chained_audit_f58"("team_id", "sequence");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_hash_chained_audit_f58" ADD CONSTRAINT "docusend_papermaker_hash_chained_audit_f58_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
