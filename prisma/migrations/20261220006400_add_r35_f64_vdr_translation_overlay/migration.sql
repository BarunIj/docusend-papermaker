-- Isolated idempotent PostgreSQL migration for R35-F64 (vdr-translation-overlay)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_vdr_translation_f64" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "target_locale" TEXT NOT NULL,
    "glossary_lock_json" JSONB NOT NULL,
    "unofficial_banner" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_vdr_translation_f64_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_vdr_translation_f64_team_id_document_id_idx" ON "docusend_papermaker_vdr_translation_f64"("team_id", "document_id", "target_locale");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f64_team_idempotency" ON "docusend_papermaker_vdr_translation_f64"("team_id", "idempotency_key");
