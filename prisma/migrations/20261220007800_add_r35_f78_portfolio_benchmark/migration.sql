-- Isolated idempotent PostgreSQL migration for R35-F78 (portfolio-benchmark)

-- CreateTable
CREATE TABLE IF NOT EXISTS "PortfolioBenchmarkCohort" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "cohortName" TEXT NOT NULL,
    "fundingStage" TEXT NOT NULL,
    "sector" TEXT NOT NULL,
    "sampleSizeK" INTEGER NOT NULL,
    "kAnonymityMin" INTEGER NOT NULL DEFAULT 20,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "medianSlideCount" INTEGER NOT NULL,
    "medianDwellSeconds" INTEGER NOT NULL,
    "p75DwellSeconds" INTEGER NOT NULL,
    "closeRatePct" DOUBLE PRECISION NOT NULL,
    "benchmarkMetricsJson" JSONB NOT NULL DEFAULT '{}',
    "cohortDigestHex" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortfolioBenchmarkCohort_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PortfolioBenchmarkUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "cohortId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PortfolioBenchmarkUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PortfolioBenchmarkCohort_teamId_fundingStage_sector_idx" ON "PortfolioBenchmarkCohort"("teamId", "fundingStage", "sector");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PortfolioBenchmarkCohort_teamId_idempotencyKey_key" ON "PortfolioBenchmarkCohort"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PortfolioBenchmarkUsageEvent_teamId_createdAt_idx" ON "PortfolioBenchmarkUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PortfolioBenchmarkUsageEvent_teamId_idempotencyKey_key" ON "PortfolioBenchmarkUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "PortfolioBenchmarkUsageEvent" ADD CONSTRAINT "PortfolioBenchmarkUsageEvent_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "PortfolioBenchmarkCohort"("id") ON DELETE CASCADE ON UPDATE CASCADE;
