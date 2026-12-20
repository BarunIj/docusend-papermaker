-- Isolated idempotent PostgreSQL migration for R35-F67 (nda-room-unlock) (generated via prisma migrate diff)

-- CreateTable
CREATE TABLE IF NOT EXISTS "NdaRoomUnlockGate" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "ndaTemplateHash" TEXT NOT NULL,
    "requiredQuorum" INTEGER NOT NULL DEFAULT 1,
    "signedCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'PENDING_QUORUM',
    "complianceStandard" TEXT NOT NULL DEFAULT 'ESIGN_EIDAS',
    "signersJson" JSONB NOT NULL DEFAULT '[]',
    "redlineFindingsJson" JSONB NOT NULL DEFAULT '[]',
    "aclGrantTokenHash" TEXT,
    "unlockedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NdaRoomUnlockGate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NdaRoomUnlockUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "gateId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NdaRoomUnlockUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NdaRoomUnlockGate_teamId_status_idx" ON "NdaRoomUnlockGate"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NdaRoomUnlockGate_teamId_dataroomId_idx" ON "NdaRoomUnlockGate"("teamId", "dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "NdaRoomUnlockGate_teamId_idempotencyKey_key" ON "NdaRoomUnlockGate"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NdaRoomUnlockUsageEvent_teamId_createdAt_idx" ON "NdaRoomUnlockUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "NdaRoomUnlockUsageEvent_teamId_idempotencyKey_key" ON "NdaRoomUnlockUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "NdaRoomUnlockUsageEvent" ADD CONSTRAINT "NdaRoomUnlockUsageEvent_gateId_fkey" FOREIGN KEY ("gateId") REFERENCES "NdaRoomUnlockGate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
