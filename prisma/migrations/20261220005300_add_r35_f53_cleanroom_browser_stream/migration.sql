-- Isolated idempotent PostgreSQL migration for R35-F53 (cleanroom-browser-stream)

-- Batch 12 (R35-F51..R35-F55) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_cleanroom_browser_stream_f53" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "codec" TEXT NOT NULL DEFAULT 'AV1',
    "frame_latency_ms" INTEGER NOT NULL DEFAULT 45,
    "zero_client_cache" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'STREAMING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_cleanroom_browser_stream_f53_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_cleanroom_browser_stream_f53_team_id_da_idx" ON "docusend_papermaker_cleanroom_browser_stream_f53"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f53_team_idempotency" ON "docusend_papermaker_cleanroom_browser_stream_f53"("team_id", "idempotency_key");
