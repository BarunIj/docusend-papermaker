-- Isolated idempotent PostgreSQL migration for R35-F72 (crm-deal-sync)

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmDealSyncRecord" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'TWENTY_CRM',
    "dealId" TEXT NOT NULL,
    "canonicalEmailHash" TEXT NOT NULL,
    "contactEmailMasked" TEXT NOT NULL,
    "dealStage" TEXT NOT NULL,
    "syncDirection" TEXT NOT NULL DEFAULT 'BIDIRECTIONAL',
    "status" TEXT NOT NULL DEFAULT 'SYNCED',
    "piiMappingJson" JSONB NOT NULL DEFAULT '{}',
    "healthNotesJson" JSONB NOT NULL DEFAULT '[]',
    "payloadDigestHex" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDealSyncRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmDealSyncUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "syncRecordId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmDealSyncUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmDealSyncRecord_teamId_status_idx" ON "CrmDealSyncRecord"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmDealSyncRecord_teamId_provider_idx" ON "CrmDealSyncRecord"("teamId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmDealSyncRecord_teamId_canonicalEmailHash_dealId_key" ON "CrmDealSyncRecord"("teamId", "canonicalEmailHash", "dealId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmDealSyncRecord_teamId_idempotencyKey_key" ON "CrmDealSyncRecord"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CrmDealSyncUsageEvent_teamId_createdAt_idx" ON "CrmDealSyncUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmDealSyncUsageEvent_teamId_idempotencyKey_key" ON "CrmDealSyncUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "CrmDealSyncUsageEvent" ADD CONSTRAINT "CrmDealSyncUsageEvent_syncRecordId_fkey" FOREIGN KEY ("syncRecordId") REFERENCES "CrmDealSyncRecord"("id") ON DELETE CASCADE ON UPDATE CASCADE;
