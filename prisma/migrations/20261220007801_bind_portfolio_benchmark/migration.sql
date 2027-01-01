BEGIN;
-- DropForeignKey
ALTER TABLE "PortfolioBenchmarkUsageEvent" DROP CONSTRAINT "PortfolioBenchmarkUsageEvent_cohortId_fkey";

-- CreateTable
CREATE TABLE "PortfolioContribution" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "attachmentId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "fundingStage" TEXT NOT NULL,
    "sector" TEXT NOT NULL,
    "closed" BOOLEAN NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortfolioContribution_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioContribution_teamId_roomId_key" ON "PortfolioContribution"("teamId", "roomId");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioContribution_teamId_documentId_key" ON "PortfolioContribution"("teamId", "documentId");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioBenchmarkCohort_teamId_id_key" ON "PortfolioBenchmarkCohort"("teamId", "id");

-- AddForeignKey
ALTER TABLE "PortfolioBenchmarkCohort" ADD CONSTRAINT "PortfolioBenchmarkCohort_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioBenchmarkUsageEvent" ADD CONSTRAINT "PortfolioBenchmarkUsageEvent_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PortfolioBenchmarkUsageEvent" ADD CONSTRAINT "PortfolioBenchmarkUsageEvent_teamId_cohortId_fkey" FOREIGN KEY ("teamId", "cohortId") REFERENCES "PortfolioBenchmarkCohort"("teamId", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "PortfolioContribution" ADD CONSTRAINT "PortfolioContribution_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
