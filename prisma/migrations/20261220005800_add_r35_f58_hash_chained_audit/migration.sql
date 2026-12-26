-- Isolated idempotent PostgreSQL migration for R35-F58 (hash-chained-audit)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_hash_chained_audit_f58" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "previous_hash" TEXT NOT NULL,
    "entry_hash" TEXT NOT NULL,
    "merkle_root" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ANCHORED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_hash_chained_audit_f58_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_hash_chained_audit_f58_team_id_dataroom_idx" ON "docusend_papermaker_hash_chained_audit_f58"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f58_team_idempotency" ON "docusend_papermaker_hash_chained_audit_f58"("team_id", "idempotency_key");
