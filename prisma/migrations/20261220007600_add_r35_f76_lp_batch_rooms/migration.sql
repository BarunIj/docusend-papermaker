-- Isolated idempotent PostgreSQL migration for R35-F76 (lp-batch-rooms)

-- CreateTable
CREATE TABLE IF NOT EXISTS "LpBatchRoomRun" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "fundName" TEXT NOT NULL,
    "quarterLabel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRY_RUN',
    "manifestChecksumHex" TEXT NOT NULL,
    "lpCount" INTEGER NOT NULL DEFAULT 0,
    "dryRunVerified" BOOLEAN NOT NULL DEFAULT false,
    "lpAllocationsJson" JSONB NOT NULL DEFAULT '[]',
    "coverNotesJson" JSONB NOT NULL DEFAULT '[]',
    "committedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LpBatchRoomRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LpBatchRoomUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "runId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LpBatchRoomUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LpBatchRoomRun_teamId_status_idx" ON "LpBatchRoomRun"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LpBatchRoomRun_teamId_quarterLabel_idx" ON "LpBatchRoomRun"("teamId", "quarterLabel");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "LpBatchRoomRun_teamId_idempotencyKey_key" ON "LpBatchRoomRun"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LpBatchRoomUsageEvent_teamId_createdAt_idx" ON "LpBatchRoomUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "LpBatchRoomUsageEvent_teamId_idempotencyKey_key" ON "LpBatchRoomUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "LpBatchRoomUsageEvent" ADD CONSTRAINT "LpBatchRoomUsageEvent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "LpBatchRoomRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
