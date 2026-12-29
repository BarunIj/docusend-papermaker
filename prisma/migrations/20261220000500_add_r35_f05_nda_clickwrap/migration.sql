-- Isolated idempotent PostgreSQL migration for R35-F05 (nda-clickwrap)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f05_state_f05" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "ndaTitle" TEXT NOT NULL,
    "ndaBodySha256" TEXT NOT NULL,
    "ruleDagJson" JSONB NOT NULL,
    "requireFullScroll" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f05_state_f05_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f05_acceptance_receipts" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "signerEmailHash" TEXT NOT NULL,
    "ndaBodySha256" TEXT NOT NULL,
    "previousChainHash" TEXT NOT NULL,
    "entryChainHash" TEXT NOT NULL,
    "hmacSignature" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f05_acceptance_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f05_state_f05_teamId_documentId_idx" ON "docusend_papermaker_core_f05_state_f05"("teamId", "documentId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "docusend_papermaker_core_f05_state_f05_teamId_idempotencyKe_key" ON "docusend_papermaker_core_f05_state_f05"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f05_acceptance_receipts_teamId_policyId_idx" ON "docusend_papermaker_f05_acceptance_receipts"("teamId", "policyId", "acceptedAt");
