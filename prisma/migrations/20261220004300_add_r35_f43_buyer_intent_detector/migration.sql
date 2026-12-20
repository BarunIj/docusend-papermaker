-- Isolated idempotent PostgreSQL migration for R35-F43 (buyer-intent-detector)

-- Batch 10 (R35-F41..R35-F45) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_buyer_intent_signals_f43" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "viewer_session_id" TEXT NOT NULL,
    "intent_score" DOUBLE PRECISION NOT NULL,
    "normalized_dwell_ms" INTEGER NOT NULL,
    "bot_filtered" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'HIGH_CONVICTION',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_buyer_intent_signals_f43_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_buyer_intent_signals_f43_team_id_viewer_idx" ON "docusend_papermaker_buyer_intent_signals_f43"("team_id", "viewer_session_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f43_team_idempotency" ON "docusend_papermaker_buyer_intent_signals_f43"("team_id", "idempotency_key");
