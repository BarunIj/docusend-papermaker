-- Isolated idempotent PostgreSQL migration for R35-F02 (investor-analytics)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f02_state_f02" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "viewerHash" TEXT NOT NULL,
    "totalPages" INTEGER NOT NULL,
    "totalDwellMs" INTEGER NOT NULL DEFAULT 0,
    "completionRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f02_state_f02_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f02_page_dwell_events" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "pageNumber" INTEGER NOT NULL,
    "dwellMs" INTEGER NOT NULL,
    "serverLatency" INTEGER NOT NULL,
    "auditChecksum" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f02_page_dwell_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f02_state_f02_teamId_documentId_st_idx" ON "docusend_papermaker_core_f02_state_f02"("teamId", "documentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "docusend_papermaker_core_f02_state_f02_teamId_idempotencyKe_key" ON "docusend_papermaker_core_f02_state_f02"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f02_page_dwell_events_teamId_sessionId__idx" ON "docusend_papermaker_f02_page_dwell_events"("teamId", "sessionId", "pageNumber");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f02_page_dwell_events" ADD CONSTRAINT "docusend_papermaker_f02_page_dwell_events_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "docusend_papermaker_core_f02_state_f02"("id") ON DELETE CASCADE ON UPDATE CASCADE;
