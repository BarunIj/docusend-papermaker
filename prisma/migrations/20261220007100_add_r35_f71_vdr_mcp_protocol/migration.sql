-- Isolated idempotent PostgreSQL migration for R35-F71 (vdr-mcp-protocol)

-- CreateTable
CREATE TABLE IF NOT EXISTS "VdrMcpSession" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "agentName" TEXT NOT NULL,
    "oauthScope" TEXT NOT NULL,
    "rebacSubject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "allowedToolsJson" JSONB NOT NULL DEFAULT '[]',
    "sandboxPolicyJson" JSONB NOT NULL DEFAULT '{}',
    "attestationSigHex" TEXT NOT NULL,
    "lastToolCallAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VdrMcpSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "VdrMcpUsageEvent" (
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

    CONSTRAINT "VdrMcpUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "VdrMcpSession_teamId_status_idx" ON "VdrMcpSession"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "VdrMcpSession_teamId_dataroomId_idx" ON "VdrMcpSession"("teamId", "dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "VdrMcpSession_teamId_idempotencyKey_key" ON "VdrMcpSession"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "VdrMcpUsageEvent_teamId_createdAt_idx" ON "VdrMcpUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "VdrMcpUsageEvent_teamId_idempotencyKey_key" ON "VdrMcpUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "VdrMcpUsageEvent" ADD CONSTRAINT "VdrMcpUsageEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "VdrMcpSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
