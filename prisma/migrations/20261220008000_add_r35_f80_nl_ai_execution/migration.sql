-- Isolated idempotent PostgreSQL migration for R35-F80 (nl-ai-execution)

-- CreateTable
CREATE TABLE IF NOT EXISTS "NlAiExecutionPlan" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT,
    "promptText" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'AWAITING_HITL_APPROVAL',
    "requiresHitlApproval" BOOLEAN NOT NULL DEFAULT true,
    "approvedByUserId" TEXT,
    "approvedAt" TIMESTAMP(3),
    "frozenAt" TIMESTAMP(3),
    "guardrailsJson" JSONB NOT NULL DEFAULT '{}',
    "stepsDagJson" JSONB NOT NULL DEFAULT '[]',
    "planSignatureHex" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NlAiExecutionPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "NlAiExecutionUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "planId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NlAiExecutionUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NlAiExecutionPlan_teamId_status_idx" ON "NlAiExecutionPlan"("teamId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "NlAiExecutionPlan_teamId_idempotencyKey_key" ON "NlAiExecutionPlan"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "NlAiExecutionUsageEvent_teamId_createdAt_idx" ON "NlAiExecutionUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "NlAiExecutionUsageEvent_teamId_idempotencyKey_key" ON "NlAiExecutionUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "NlAiExecutionUsageEvent" ADD CONSTRAINT "NlAiExecutionUsageEvent_planId_fkey" FOREIGN KEY ("planId") REFERENCES "NlAiExecutionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
