-- Isolated idempotent PostgreSQL migration for R35-F39 (desktop-sync)

-- Batch 9 (R35-F36..R35-F40) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_desktop_sync_state_f39" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    "pending_ops_json" JSONB NOT NULL,
    "air_gapped_mode" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'SYNCED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_desktop_sync_state_f39_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_desktop_sync_state_f39_team_id_device_i_idx" ON "docusend_papermaker_desktop_sync_state_f39"("team_id", "device_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f39_team_idempotency" ON "docusend_papermaker_desktop_sync_state_f39"("team_id", "idempotency_key");
