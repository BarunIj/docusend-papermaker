-- Isolated idempotent PostgreSQL migration for R35-F54 (pii-redaction-gate)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_pii_redaction_gate_f54" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "findings_count" INTEGER NOT NULL DEFAULT 0,
    "findings_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'BLOCKED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_pii_redaction_gate_f54_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_pii_redaction_gate_f54_team_id_document_idx" ON "docusend_papermaker_pii_redaction_gate_f54"("team_id", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f54_team_idempotency" ON "docusend_papermaker_pii_redaction_gate_f54"("team_id", "idempotency_key");
