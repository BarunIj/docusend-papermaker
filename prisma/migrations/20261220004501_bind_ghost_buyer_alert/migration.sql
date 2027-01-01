BEGIN;
-- CreateTable
CREATE TABLE "GhostDigestSchedule" (
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "nextRun" TIMESTAMP(3) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "GhostDigestSchedule_pkey" PRIMARY KEY ("teamId","dataroomId","ownerId")
);

-- CreateIndex
CREATE INDEX "GhostDigestSchedule_active_nextRun_idx" ON "GhostDigestSchedule"("active", "nextRun");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_ghost_buyer_alerts_f45" ADD CONSTRAINT "docusend_papermaker_ghost_buyer_alerts_f45_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GhostDigestSchedule" ADD CONSTRAINT "GhostDigestSchedule_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
