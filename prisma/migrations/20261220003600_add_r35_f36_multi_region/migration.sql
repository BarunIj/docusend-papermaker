-- Isolated idempotent PostgreSQL migration for R35-F36 (multi-region)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_regional_shard_directory_f36" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "home_region" TEXT NOT NULL,
    "replica_regions" JSONB NOT NULL,
    "ttfb_p95_ms" INTEGER NOT NULL DEFAULT 48,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE_ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_regional_shard_directory_f36_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_regional_shard_directory_f36_team_id_ho_idx" ON "docusend_papermaker_regional_shard_directory_f36"("team_id", "home_region");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f36_team_idempotency" ON "docusend_papermaker_regional_shard_directory_f36"("team_id", "idempotency_key");
