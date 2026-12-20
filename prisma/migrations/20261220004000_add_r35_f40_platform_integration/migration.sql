-- Isolated idempotent PostgreSQL migration for R35-F40 (platform-integration)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_platform_integration_bindings_f40" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "platform_id" TEXT NOT NULL,
    "binding_status" TEXT NOT NULL DEFAULT 'STANDALONE_FALLBACK',
    "zed_token" TEXT,
    "hop_overhead_ms" INTEGER NOT NULL DEFAULT 14,
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_platform_integration_bindings_f40_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_platform_integration_bindings_f40_team__idx" ON "docusend_papermaker_platform_integration_bindings_f40"("team_id", "platform_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f40_team_idempotency" ON "docusend_papermaker_platform_integration_bindings_f40"("team_id", "idempotency_key");
