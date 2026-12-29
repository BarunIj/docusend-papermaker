-- Isolated idempotent PostgreSQL migration for R35-F51 (excel-cell-masking)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_excel_cell_masking_f51" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "masked_tabs_json" JSONB NOT NULL,
    "masked_columns_json" JSONB NOT NULL,
    "strip_formulas" BOOLEAN NOT NULL DEFAULT true,
    "allow_raw_download" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_excel_cell_masking_f51_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_excel_cell_masking_f51_team_id_document_idx" ON "docusend_papermaker_excel_cell_masking_f51"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f51_team_idempotency" ON "docusend_papermaker_excel_cell_masking_f51"("team_id", "idempotency_key");
