-- Isolated idempotent PostgreSQL migration for R35-F49 (deal-velocity-predictor)

-- Batch 11 (R35-F46..R35-F50) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_deal_velocity_predictions_f49" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "deal_id" TEXT NOT NULL,
    "close_probability_pct" DOUBLE PRECISION NOT NULL,
    "estimated_days_to_close" INTEGER NOT NULL,
    "bayesian_prior_used" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_deal_velocity_predictions_f49_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_deal_velocity_predictions_f49_team_id_d_idx" ON "docusend_papermaker_deal_velocity_predictions_f49"("team_id", "deal_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f49_team_idempotency" ON "docusend_papermaker_deal_velocity_predictions_f49"("team_id", "idempotency_key");
