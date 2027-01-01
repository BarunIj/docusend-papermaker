-- Isolated idempotent PostgreSQL migration for R35-F48 (smart-folder-indexer)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_smart_folder_index_f48" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "file_count" INTEGER NOT NULL,
    "numbered_tree_json" JSONB NOT NULL,
    "processing_secs" INTEGER NOT NULL DEFAULT 12,
    "status" TEXT NOT NULL DEFAULT 'STAGED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_smart_folder_index_f48_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_smart_folder_index_f48_team_id_dataroom_idx" ON "docusend_papermaker_smart_folder_index_f48"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f48_team_idempotency" ON "docusend_papermaker_smart_folder_index_f48"("team_id", "idempotency_key");
