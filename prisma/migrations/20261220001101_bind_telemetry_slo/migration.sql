BEGIN;
-- AlterTable
ALTER TABLE "WorkspaceWindow" ADD COLUMN     "failedSince" TIMESTAMP(3),
ADD COLUMN     "failureCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "resumeAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "WorkspaceSpan" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "verb" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "units" INTEGER NOT NULL,
    "sampled" BOOLEAN NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceSpan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WorkspaceSpan_teamId_feature_observedAt_idx" ON "WorkspaceSpan"("teamId", "feature", "observedAt");

-- CreateIndex
CREATE INDEX "WorkspaceSpan_teamId_observedAt_idx" ON "WorkspaceSpan"("teamId", "observedAt");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_telemetry_slo_windows_f11" ADD CONSTRAINT "docusend_papermaker_telemetry_slo_windows_f11_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkspaceSpan" ADD CONSTRAINT "WorkspaceSpan_teamId_feature_fkey" FOREIGN KEY ("teamId", "feature") REFERENCES "WorkspaceWindow"("teamId", "feature") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
