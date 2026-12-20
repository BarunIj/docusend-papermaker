-- Isolated idempotent PostgreSQL migration for R35-F24 (pdf-export)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_document_export_jobs_f24" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "template_key" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'PDF_A',
    "artifact_sha256" TEXT NOT NULL,
    "render_ms" INTEGER NOT NULL DEFAULT 350,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_document_export_jobs_f24_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_document_export_jobs_f24_team_id_docume_idx" ON "docusend_papermaker_document_export_jobs_f24"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f24_team_idempotency" ON "docusend_papermaker_document_export_jobs_f24"("team_id", "idempotency_key");
