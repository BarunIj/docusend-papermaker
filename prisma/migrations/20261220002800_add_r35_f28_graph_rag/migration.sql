-- Isolated idempotent PostgreSQL migration for R35-F28 (graph-rag)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_graph_sync_entities_f28" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "entity_key" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL DEFAULT 'DOCUMENT',
    "edges_json" JSONB NOT NULL,
    "hop_depth" INTEGER NOT NULL DEFAULT 2,
    "query_p95_ms" INTEGER NOT NULL DEFAULT 85,
    "status" TEXT NOT NULL DEFAULT 'INDEXED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_graph_sync_entities_f28_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_graph_sync_entities_f28_team_id_entity__idx" ON "docusend_papermaker_graph_sync_entities_f28"("team_id", "entity_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f28_team_idempotency" ON "docusend_papermaker_graph_sync_entities_f28"("team_id", "idempotency_key");
