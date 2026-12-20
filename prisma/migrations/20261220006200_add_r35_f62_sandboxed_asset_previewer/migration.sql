-- Isolated idempotent PostgreSQL migration for R35-F62 (sandboxed-asset-previewer)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_sandboxed_preview_f62" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "asset_kind" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "estimated_load_ms" INTEGER NOT NULL,
    "read_only_watermark" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_sandboxed_preview_f62_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_sandboxed_preview_f62_team_id_asset_id_idx" ON "docusend_papermaker_sandboxed_preview_f62"("team_id", "asset_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f62_team_idempotency" ON "docusend_papermaker_sandboxed_preview_f62"("team_id", "idempotency_key");
