-- Isolated idempotent PostgreSQL migration for R35-F50 (version-diff-overlay)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_version_diff_overlays_f50" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "from_version" INTEGER NOT NULL,
    "to_version" INTEGER NOT NULL,
    "render_latency_ms" INTEGER NOT NULL DEFAULT 420,
    "deltas_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_version_diff_overlays_f50_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_version_diff_overlays_f50_team_id_docum_idx" ON "docusend_papermaker_version_diff_overlays_f50"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f50_team_idempotency" ON "docusend_papermaker_version_diff_overlays_f50"("team_id", "idempotency_key");
