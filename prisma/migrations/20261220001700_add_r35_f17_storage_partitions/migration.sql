-- Isolated idempotent PostgreSQL migration for R35-F17 (storage-partitions)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_storage_partition_catalog_f17" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "partition_key" TEXT NOT NULL,
    "storage_tier" TEXT NOT NULL DEFAULT 'HOT',
    "range_start" TEXT NOT NULL,
    "range_end" TEXT NOT NULL,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "size_bytes" BIGINT NOT NULL DEFAULT 0,
    "backup_checksum" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_storage_partition_catalog_f17_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_storage_partition_catalog_f17_team_id_p_idx" ON "docusend_papermaker_storage_partition_catalog_f17"("team_id", "partition_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f17_team_idempotency" ON "docusend_papermaker_storage_partition_catalog_f17"("team_id", "idempotency_key");
