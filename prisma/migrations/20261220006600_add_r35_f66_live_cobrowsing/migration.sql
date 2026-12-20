-- Isolated idempotent PostgreSQL migration for R35-F66 (live-cobrowsing) (generated via prisma migrate diff)

-- CreateTable
CREATE TABLE IF NOT EXISTS "LiveCobrowsingSession" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "hostUserId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "currentPage" INTEGER NOT NULL DEFAULT 1,
    "pointerX" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "pointerY" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "pointerSyncMs" INTEGER NOT NULL DEFAULT 25,
    "reconnectSequence" INTEGER NOT NULL DEFAULT 0,
    "actionItemsJson" JSONB NOT NULL DEFAULT '[]',
    "telemetryJson" JSONB NOT NULL DEFAULT '{}',
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LiveCobrowsingSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LiveCobrowsingUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "sessionId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LiveCobrowsingUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LiveCobrowsingSession_teamId_status_idx" ON "LiveCobrowsingSession"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LiveCobrowsingSession_teamId_dataroomId_idx" ON "LiveCobrowsingSession"("teamId", "dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "LiveCobrowsingSession_teamId_idempotencyKey_key" ON "LiveCobrowsingSession"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LiveCobrowsingUsageEvent_teamId_createdAt_idx" ON "LiveCobrowsingUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "LiveCobrowsingUsageEvent_teamId_idempotencyKey_key" ON "LiveCobrowsingUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
ALTER TABLE "LiveCobrowsingUsageEvent" ADD CONSTRAINT "LiveCobrowsingUsageEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "LiveCobrowsingSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
