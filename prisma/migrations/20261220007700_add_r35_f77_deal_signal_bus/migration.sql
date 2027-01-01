-- Isolated idempotent PostgreSQL migration for R35-F77 (deal-signal-bus)

-- CreateTable
CREATE TABLE IF NOT EXISTS "DealSignalSubscription" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "targetUrl" TEXT NOT NULL,
    "workflowBusTarget" TEXT NOT NULL DEFAULT 'R03_N8N',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "minDwellSeconds" INTEGER NOT NULL DEFAULT 120,
    "maxRetries" INTEGER NOT NULL DEFAULT 5,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "deadLetterCount" INTEGER NOT NULL DEFAULT 0,
    "lastSignatureHex" TEXT NOT NULL,
    "deadLetterQueueJson" JSONB NOT NULL DEFAULT '[]',
    "signalFilterJson" JSONB NOT NULL DEFAULT '{}',
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DealSignalSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DealSignalUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "subscriptionId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DealSignalUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DealSignalSubscription_teamId_status_idx" ON "DealSignalSubscription"("teamId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DealSignalSubscription_teamId_idempotencyKey_key" ON "DealSignalSubscription"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DealSignalUsageEvent_teamId_createdAt_idx" ON "DealSignalUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DealSignalUsageEvent_teamId_idempotencyKey_key" ON "DealSignalUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "DealSignalUsageEvent" ADD CONSTRAINT "DealSignalUsageEvent_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "DealSignalSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
