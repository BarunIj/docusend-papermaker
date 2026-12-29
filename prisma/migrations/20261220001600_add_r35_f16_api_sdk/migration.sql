-- Isolated idempotent PostgreSQL migration for R35-F16 (api-sdk)

-- Batch 5 (R35-F16..R35-F20) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_api_key_grants_f16" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "sdk_language" TEXT NOT NULL DEFAULT 'typescript',
    "contract_version" TEXT NOT NULL DEFAULT 'v1.0.0',
    "scopes_json" JSONB NOT NULL,
    "expires_at" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_api_key_grants_f16_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_api_key_grants_f16_team_id_status_idx" ON "docusend_papermaker_api_key_grants_f16"("team_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f16_team_idempotency" ON "docusend_papermaker_api_key_grants_f16"("team_id", "idempotency_key");
