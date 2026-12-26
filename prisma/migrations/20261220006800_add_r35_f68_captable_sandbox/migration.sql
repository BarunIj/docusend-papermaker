-- Isolated idempotent PostgreSQL migration for R35-F68 (captable-sandbox) (generated via prisma migrate diff)

-- CreateTable
CREATE TABLE IF NOT EXISTS "CapTableSandboxModel" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "preMoneyValuationUsd" DOUBLE PRECISION NOT NULL,
    "newInvestmentUsd" DOUBLE PRECISION NOT NULL,
    "optionPoolPct" DOUBLE PRECISION NOT NULL,
    "revenueGrowthPct" DOUBLE PRECISION NOT NULL DEFAULT 45,
    "grossMarginPct" DOUBLE PRECISION NOT NULL DEFAULT 75,
    "boundsJson" JSONB NOT NULL DEFAULT '{}',
    "scenarioOutputJson" JSONB NOT NULL DEFAULT '{}',
    "goldenCellParityHash" TEXT NOT NULL,
    "allowRawSheetExport" BOOLEAN NOT NULL DEFAULT false,
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CapTableSandboxModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CapTableSandboxUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "modelId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CapTableSandboxUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CapTableSandboxModel_teamId_status_idx" ON "CapTableSandboxModel"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CapTableSandboxModel_teamId_dataroomId_idx" ON "CapTableSandboxModel"("teamId", "dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CapTableSandboxModel_teamId_idempotencyKey_key" ON "CapTableSandboxModel"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CapTableSandboxUsageEvent_teamId_createdAt_idx" ON "CapTableSandboxUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CapTableSandboxUsageEvent_teamId_idempotencyKey_key" ON "CapTableSandboxUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "CapTableSandboxUsageEvent" ADD CONSTRAINT "CapTableSandboxUsageEvent_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "CapTableSandboxModel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
