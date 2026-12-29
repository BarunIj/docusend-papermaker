-- Isolated idempotent PostgreSQL migration for R35-F22 (crdt-collab)

-- Batch 6 (R35-F21..R35-F25) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_collab_crdt_snapshots_f22" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "room_id" TEXT NOT NULL,
    "state_vector_hex" TEXT NOT NULL,
    "active_editors" INTEGER NOT NULL DEFAULT 1,
    "propagation_ms" INTEGER NOT NULL DEFAULT 12,
    "status" TEXT NOT NULL DEFAULT 'SYNCED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_collab_crdt_snapshots_f22_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_collab_crdt_snapshots_f22_team_id_docum_idx" ON "docusend_papermaker_collab_crdt_snapshots_f22"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f22_team_idempotency" ON "docusend_papermaker_collab_crdt_snapshots_f22"("team_id", "idempotency_key");
