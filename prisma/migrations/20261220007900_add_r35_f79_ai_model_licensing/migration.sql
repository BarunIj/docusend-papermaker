-- Isolated idempotent PostgreSQL migration for R35-F79 (ai-model-licensing)

-- CreateTable
CREATE TABLE IF NOT EXISTS "AiModelLicenseAudit" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "modality" TEXT NOT NULL,
    "weightLicense" TEXT NOT NULL,
    "commercialSafe" BOOLEAN NOT NULL DEFAULT true,
    "deploymentTier" TEXT NOT NULL DEFAULT 'BALANCED_L40S',
    "vramGb" DOUBLE PRECISION NOT NULL,
    "costPer1kDocsUsd" DOUBLE PRECISION NOT NULL,
    "grossMarginPct" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "auditDigestHex" TEXT NOT NULL,
    "auditMetadataJson" JSONB NOT NULL DEFAULT '{}',
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiModelLicenseAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AiModelLicenseUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "auditId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiModelLicenseUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AiModelLicenseAudit_teamId_status_idx" ON "AiModelLicenseAudit"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AiModelLicenseAudit_teamId_modelId_idx" ON "AiModelLicenseAudit"("teamId", "modelId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AiModelLicenseAudit_teamId_idempotencyKey_key" ON "AiModelLicenseAudit"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AiModelLicenseUsageEvent_teamId_createdAt_idx" ON "AiModelLicenseUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AiModelLicenseUsageEvent_teamId_idempotencyKey_key" ON "AiModelLicenseUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "AiModelLicenseUsageEvent" ADD CONSTRAINT "AiModelLicenseUsageEvent_auditId_fkey" FOREIGN KEY ("auditId") REFERENCES "AiModelLicenseAudit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
