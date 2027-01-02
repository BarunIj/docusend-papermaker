-- AddForeignKey
ALTER TABLE "docusend_papermaker_dual_custody_release_f59" ADD CONSTRAINT "docusend_papermaker_dual_custody_release_f59_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
