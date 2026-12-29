-- Isolated idempotent PostgreSQL migration for R35-F70 (offline-briefcase) (generated via prisma migrate diff)

-- CreateTable
CREATE TABLE IF NOT EXISTS "OfflineBriefcaseBundle" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "recipientUserId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "cipherAlgorithm" TEXT NOT NULL DEFAULT 'AES-256-GCM',
    "encryptedPayloadB64" TEXT NOT NULL,
    "ivHex" TEXT NOT NULL,
    "authTagHex" TEXT NOT NULL,
    "leaseTokenSignature" TEXT NOT NULL,
    "leaseExpiresAt" TIMESTAMP(3) NOT NULL,
    "maxClockSkewSec" INTEGER NOT NULL DEFAULT 60,
    "execBriefDigest" TEXT NOT NULL,
    "wipedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OfflineBriefcaseBundle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "OfflineBriefcaseUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "bundleId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfflineBriefcaseUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OfflineBriefcaseBundle_teamId_status_idx" ON "OfflineBriefcaseBundle"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OfflineBriefcaseBundle_teamId_recipientUserId_idx" ON "OfflineBriefcaseBundle"("teamId", "recipientUserId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OfflineBriefcaseBundle_teamId_idempotencyKey_key" ON "OfflineBriefcaseBundle"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "OfflineBriefcaseUsageEvent_teamId_createdAt_idx" ON "OfflineBriefcaseUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "OfflineBriefcaseUsageEvent_teamId_idempotencyKey_key" ON "OfflineBriefcaseUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "OfflineBriefcaseUsageEvent" ADD CONSTRAINT "OfflineBriefcaseUsageEvent_bundleId_fkey" FOREIGN KEY ("bundleId") REFERENCES "OfflineBriefcaseBundle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
