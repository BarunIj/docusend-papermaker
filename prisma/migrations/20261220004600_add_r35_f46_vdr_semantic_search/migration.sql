-- Isolated idempotent PostgreSQL migration for R35-F46 (vdr-semantic-search)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_vdr_semantic_search_f46" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "query_text" TEXT NOT NULL,
    "matched_bbox_json" JSONB NOT NULL,
    "search_latency_ms" INTEGER NOT NULL DEFAULT 110,
    "status" TEXT NOT NULL DEFAULT 'INDEXED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_vdr_semantic_search_f46_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_vdr_semantic_search_f46_team_id_dataroo_idx" ON "docusend_papermaker_vdr_semantic_search_f46"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f46_team_idempotency" ON "docusend_papermaker_vdr_semantic_search_f46"("team_id", "idempotency_key");
