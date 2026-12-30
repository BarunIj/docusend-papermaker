BEGIN;
-- CreateTable
CREATE TABLE "InvestorReadingReport" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "auditChecksum" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvestorReadingReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InvestorReadingReport_teamId_roomId_createdAt_idx" ON "InvestorReadingReport"("teamId", "roomId", "createdAt");

-- AddForeignKey
ALTER TABLE "InvestorReadingReport" ADD CONSTRAINT "InvestorReadingReport_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
