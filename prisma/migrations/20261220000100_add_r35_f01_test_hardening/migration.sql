-- Isolated idempotent PostgreSQL migration for R35-F01 (test-hardening)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f01_state_f01" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "suiteName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "dagGraphJson" JSONB NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "passedCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f01_state_f01_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f01_checkpoints" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "auditChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f01_checkpoints_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f01_state_f01_teamId_status_idx" ON "docusend_papermaker_core_f01_state_f01"("teamId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "docusend_papermaker_core_f01_state_f01_teamId_idempotencyKe_key" ON "docusend_papermaker_core_f01_state_f01"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f01_checkpoints_teamId_runId_createdAt_idx" ON "docusend_papermaker_f01_checkpoints"("teamId", "runId", "createdAt");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f01_checkpoints" ADD CONSTRAINT "docusend_papermaker_f01_checkpoints_runId_fkey" FOREIGN KEY ("runId") REFERENCES "docusend_papermaker_core_f01_state_f01"("id") ON DELETE CASCADE ON UPDATE CASCADE;
