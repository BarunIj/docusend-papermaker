-- Isolated idempotent PostgreSQL migration for R35-F41 (diligence-qa-triage)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_diligence_qa_triage_f41" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "bidder_group_id" TEXT NOT NULL,
    "question_text" TEXT NOT NULL,
    "extractive_answer" TEXT NOT NULL,
    "citations_json" JSONB NOT NULL,
    "triage_latency_mins" INTEGER NOT NULL DEFAULT 18,
    "status" TEXT NOT NULL DEFAULT 'ANSWERED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_diligence_qa_triage_f41_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_diligence_qa_triage_f41_team_id_bidder__idx" ON "docusend_papermaker_diligence_qa_triage_f41"("team_id", "bidder_group_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f41_team_idempotency" ON "docusend_papermaker_diligence_qa_triage_f41"("team_id", "idempotency_key");
