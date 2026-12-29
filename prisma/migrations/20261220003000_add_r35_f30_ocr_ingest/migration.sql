-- Isolated idempotent PostgreSQL migration for R35-F30 (ocr-ingest)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_ocr_extraction_jobs_f30" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "engine_tier" TEXT NOT NULL DEFAULT 'SURYA_FAST',
    "page_count" INTEGER NOT NULL DEFAULT 1,
    "confidence_score" DOUBLE PRECISION NOT NULL DEFAULT 0.95,
    "ms_per_page" INTEGER NOT NULL DEFAULT 110,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_ocr_extraction_jobs_f30_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_ocr_extraction_jobs_f30_team_id_documen_idx" ON "docusend_papermaker_ocr_extraction_jobs_f30"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f30_team_idempotency" ON "docusend_papermaker_ocr_extraction_jobs_f30"("team_id", "idempotency_key");
