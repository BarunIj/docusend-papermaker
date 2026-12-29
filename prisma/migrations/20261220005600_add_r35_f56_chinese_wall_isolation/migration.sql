-- Isolated idempotent PostgreSQL migration for R35-F56 (chinese-wall-isolation)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_chinese_wall_f56" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "wall_group_key_hash" TEXT NOT NULL,
    "isolated_groups_json" JSONB NOT NULL,
    "clean_team_only" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_chinese_wall_f56_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_chinese_wall_f56_team_id_dataroom_id_idx" ON "docusend_papermaker_chinese_wall_f56"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f56_team_idempotency" ON "docusend_papermaker_chinese_wall_f56"("team_id", "idempotency_key");
