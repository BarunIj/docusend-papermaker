-- Isolated idempotent PostgreSQL migration for R35-F75 (cloud-delta-mirror)

-- CreateTable
CREATE TABLE IF NOT EXISTS "CloudDeltaMirrorJob" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "sourceUri" TEXT NOT NULL,
    "oauthScopesJson" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "lastChecksumHex" TEXT NOT NULL,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "materialChangesJson" JSONB NOT NULL DEFAULT '[]',
    "dependencyGraphJson" JSONB NOT NULL DEFAULT '[]',
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CloudDeltaMirrorJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CloudDeltaMirrorUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "jobId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CloudDeltaMirrorUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CloudDeltaMirrorJob_teamId_status_idx" ON "CloudDeltaMirrorJob"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CloudDeltaMirrorJob_teamId_provider_idx" ON "CloudDeltaMirrorJob"("teamId", "provider");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CloudDeltaMirrorJob_teamId_idempotencyKey_key" ON "CloudDeltaMirrorJob"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CloudDeltaMirrorUsageEvent_teamId_createdAt_idx" ON "CloudDeltaMirrorUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CloudDeltaMirrorUsageEvent_teamId_idempotencyKey_key" ON "CloudDeltaMirrorUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "CloudDeltaMirrorUsageEvent" ADD CONSTRAINT "CloudDeltaMirrorUsageEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "CloudDeltaMirrorJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
