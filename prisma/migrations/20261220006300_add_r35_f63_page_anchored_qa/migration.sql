-- Isolated idempotent PostgreSQL migration for R35-F63 (page-anchored-qa)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_page_anchored_qa_f63" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "bidder_group_id" TEXT NOT NULL,
    "page_number" INTEGER NOT NULL,
    "anchor_json" JSONB NOT NULL,
    "question_text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_page_anchored_qa_f63_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_page_anchored_qa_f63_team_id_document_i_idx" ON "docusend_papermaker_page_anchored_qa_f63"("team_id", "document_id", "bidder_group_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f63_team_idempotency" ON "docusend_papermaker_page_anchored_qa_f63"("team_id", "idempotency_key");
