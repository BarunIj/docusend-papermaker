-- Isolated idempotent PostgreSQL migration for R35-F09 (vdr-ai-qa)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f06_state_f06" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer_text" TEXT NOT NULL,
    "citation_count" INTEGER NOT NULL DEFAULT 0,
    "degraded_mode" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f06_state_f06_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f06_citations" (
    "id" TEXT NOT NULL,
    "query_id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "snippet" TEXT NOT NULL,
    "rrf_score" DOUBLE PRECISION NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f06_citations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f06_state_f06_team_id_dataroom_id_idx" ON "docusend_papermaker_core_f06_state_f06"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f06_team_idempotency" ON "docusend_papermaker_core_f06_state_f06"("team_id", "idempotency_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f06_citations_team_id_query_id_idx" ON "docusend_papermaker_f06_citations"("team_id", "query_id");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "docusend_papermaker_f06_citations" ADD CONSTRAINT "docusend_papermaker_f06_citations_query_id_fkey" FOREIGN KEY ("query_id") REFERENCES "docusend_papermaker_core_f06_state_f06"("id") ON DELETE CASCADE ON UPDATE CASCADE;
