-- CreateIndex
CREATE UNIQUE INDEX "uq_f25_revision" ON "docusend_papermaker_experiment_assignments_f25"("team_id", "flag_key", "subject_key", "version");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_experiment_assignments_f25" ADD CONSTRAINT "docusend_papermaker_experiment_assignments_f25_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
