-- Isolated idempotent PostgreSQL migration for R35-F73 (deal-pass-metering)

-- CreateTable
CREATE TABLE IF NOT EXISTS "DealPassSubscription" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "skuCode" TEXT NOT NULL DEFAULT 'DEAL_PASS_90D_249',
    "priceCents" INTEGER NOT NULL DEFAULT 24900,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "annualUpgradeCreditCents" INTEGER NOT NULL DEFAULT 24900,
    "upgradedToAnnualAt" TIMESTAMP(3),
    "invoiceProviderRef" TEXT,
    "webhookSignatureHex" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DealPassSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DealPassUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "passId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DealPassUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DealPassSubscription_teamId_status_idx" ON "DealPassSubscription"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DealPassSubscription_teamId_dealId_idx" ON "DealPassSubscription"("teamId", "dealId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DealPassSubscription_teamId_idempotencyKey_key" ON "DealPassSubscription"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DealPassUsageEvent_teamId_createdAt_idx" ON "DealPassUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DealPassUsageEvent_teamId_idempotencyKey_key" ON "DealPassUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "DealPassUsageEvent" ADD CONSTRAINT "DealPassUsageEvent_passId_fkey" FOREIGN KEY ("passId") REFERENCES "DealPassSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
