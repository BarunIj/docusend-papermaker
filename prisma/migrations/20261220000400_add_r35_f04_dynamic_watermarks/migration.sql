-- Isolated idempotent PostgreSQL migration for R35-F04 (dynamic-watermarks)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f04_state_f04" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "templateText" TEXT NOT NULL,
    "opacity" DOUBLE PRECISION NOT NULL DEFAULT 0.25,
    "rotationDeg" INTEGER NOT NULL DEFAULT -35,
    "screenshotFenceEnabled" BOOLEAN NOT NULL DEFAULT true,
    "blurOnFocusLoss" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f04_state_f04_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f04_render_audits" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "viewerHash" TEXT NOT NULL,
    "encryptedForensicPayload" TEXT NOT NULL,
    "forensicSignature" TEXT NOT NULL,
    "fenceRiskScore" DOUBLE PRECISION NOT NULL,
    "degradedFallbackUsed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f04_render_audits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f04_state_f04_teamId_documentId_idx" ON "docusend_papermaker_core_f04_state_f04"("teamId", "documentId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "docusend_papermaker_core_f04_state_f04_teamId_idempotencyKe_key" ON "docusend_papermaker_core_f04_state_f04"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f04_render_audits_teamId_policyId_creat_idx" ON "docusend_papermaker_f04_render_audits"("teamId", "policyId", "createdAt");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f04_render_audits" ADD CONSTRAINT "docusend_papermaker_f04_render_audits_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "docusend_papermaker_core_f04_state_f04"("id") ON DELETE CASCADE ON UPDATE CASCADE;
