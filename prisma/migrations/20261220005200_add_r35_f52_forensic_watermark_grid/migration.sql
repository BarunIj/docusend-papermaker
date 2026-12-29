-- Isolated idempotent PostgreSQL migration for R35-F52 (forensic-watermark-grid)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_forensic_watermark_grid_f52" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "forensic_hash" TEXT NOT NULL,
    "luminance_alpha" DOUBLE PRECISION NOT NULL DEFAULT 0.18,
    "grid_density" INTEGER NOT NULL DEFAULT 6,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_forensic_watermark_grid_f52_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_forensic_watermark_grid_f52_team_id_doc_idx" ON "docusend_papermaker_forensic_watermark_grid_f52"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f52_team_idempotency" ON "docusend_papermaker_forensic_watermark_grid_f52"("team_id", "idempotency_key");
