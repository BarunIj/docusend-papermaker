-- Isolated idempotent PostgreSQL migration for R35-F32 (plugin-runtime)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_installed_extensions_f32" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "plugin_key" TEXT NOT NULL,
    "hook_point" TEXT NOT NULL,
    "capabilities_json" JSONB NOT NULL,
    "cold_start_ms" INTEGER NOT NULL DEFAULT 12,
    "status" TEXT NOT NULL DEFAULT 'ENABLED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_installed_extensions_f32_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_installed_extensions_f32_team_id_plugin_idx" ON "docusend_papermaker_installed_extensions_f32"("team_id", "plugin_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f32_team_idempotency" ON "docusend_papermaker_installed_extensions_f32"("team_id", "idempotency_key");
