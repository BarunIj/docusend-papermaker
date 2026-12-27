BEGIN;
-- AddForeignKey
ALTER TABLE "docusend_papermaker_smart_folder_index_f48" ADD CONSTRAINT "docusend_papermaker_smart_folder_index_f48_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
