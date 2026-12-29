-- Isolated idempotent PostgreSQL migration for R35-F33 (i18n-compliance)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_i18n_override_bundles_f33" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'LTR',
    "region_code" TEXT NOT NULL DEFAULT 'GLOBAL',
    "gzip_size_bytes" INTEGER NOT NULL DEFAULT 4096,
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_i18n_override_bundles_f33_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_i18n_override_bundles_f33_team_id_local_idx" ON "docusend_papermaker_i18n_override_bundles_f33"("team_id", "locale");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f33_team_idempotency" ON "docusend_papermaker_i18n_override_bundles_f33"("team_id", "idempotency_key");
