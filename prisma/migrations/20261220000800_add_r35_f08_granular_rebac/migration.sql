-- Isolated idempotent PostgreSQL migration for R35-F08 (granular-rebac)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f07_state_f07" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "principal_id" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "permission_mask" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f07_state_f07_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f07_state_f07_team_id_resource_typ_idx" ON "docusend_papermaker_core_f07_state_f07"("team_id", "resource_type", "resource_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f07_team_idempotency" ON "docusend_papermaker_core_f07_state_f07"("team_id", "idempotency_key");
