-- Isolated idempotent PostgreSQL migration for R35-F69 (post-close-vault) (generated via prisma migrate diff)

-- CreateTable
CREATE TABLE IF NOT EXISTS "PostCloseHandoverVault" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "storageTier" TEXT NOT NULL DEFAULT 'R2_COLD_ARCHIVE',
    "wormSealed" BOOLEAN NOT NULL DEFAULT false,
    "wormRetentionUntil" TIMESTAMP(3) NOT NULL,
    "closingBinderDigest" TEXT NOT NULL,
    "covenantsJson" JSONB NOT NULL DEFAULT '[]',
    "earnoutMilestonesJson" JSONB NOT NULL DEFAULT '[]',
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PostCloseHandoverVault_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PostCloseHandoverUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "vaultId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostCloseHandoverUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostCloseHandoverVault_teamId_status_idx" ON "PostCloseHandoverVault"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostCloseHandoverVault_teamId_dealId_idx" ON "PostCloseHandoverVault"("teamId", "dealId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PostCloseHandoverVault_teamId_idempotencyKey_key" ON "PostCloseHandoverVault"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostCloseHandoverUsageEvent_teamId_createdAt_idx" ON "PostCloseHandoverUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PostCloseHandoverUsageEvent_teamId_idempotencyKey_key" ON "PostCloseHandoverUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "PostCloseHandoverUsageEvent" ADD CONSTRAINT "PostCloseHandoverUsageEvent_vaultId_fkey" FOREIGN KEY ("vaultId") REFERENCES "PostCloseHandoverVault"("id") ON DELETE CASCADE ON UPDATE CASCADE;
