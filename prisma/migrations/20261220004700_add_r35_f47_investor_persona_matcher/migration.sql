-- Isolated idempotent PostgreSQL migration for R35-F47 (investor-persona-matcher)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_investor_persona_matches_f47" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "invite_domain" TEXT NOT NULL,
    "inferred_persona" TEXT NOT NULL,
    "thesis_score" DOUBLE PRECISION NOT NULL,
    "gdpr_opt_out" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'MATCHED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_investor_persona_matches_f47_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_investor_persona_matches_f47_team_id_in_idx" ON "docusend_papermaker_investor_persona_matches_f47"("team_id", "invite_domain");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f47_team_idempotency" ON "docusend_papermaker_investor_persona_matches_f47"("team_id", "idempotency_key");
