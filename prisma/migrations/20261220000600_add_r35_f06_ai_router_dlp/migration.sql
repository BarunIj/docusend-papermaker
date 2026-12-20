-- Isolated idempotent PostgreSQL migration for R35-F06 (ai-router-dlp)

-- Batch 3 (R35-F06..R35-F10) Exact Prisma Migrate Diff (Idempotent)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_ai_routing_traces_f10" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "selected_model" TEXT NOT NULL,
    "pareto_score" DOUBLE PRECISION NOT NULL,
    "dlp_redaction_count" INTEGER NOT NULL DEFAULT 0,
    "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
    "completion_tokens" INTEGER NOT NULL DEFAULT 0,
    "estimated_cost_micros" INTEGER NOT NULL DEFAULT 0,
    "server_latency_ms" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_ai_routing_traces_f10_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f10_budget_ledger" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "token_quota" INTEGER NOT NULL DEFAULT 100000,
    "tokens_consumed" INTEGER NOT NULL DEFAULT 0,
    "cost_micros_consumed" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_f10_budget_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_ai_routing_traces_f10_team_id_status_idx" ON "docusend_papermaker_ai_routing_traces_f10"("team_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f10_team_idempotency" ON "docusend_papermaker_ai_routing_traces_f10"("team_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "docusend_papermaker_f10_budget_ledger_team_id_key" ON "docusend_papermaker_f10_budget_ledger"("team_id");
