-- Isolated idempotent PostgreSQL migration for R35-F42 (ma-readiness-scorer)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_ma_readiness_scores_f42" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "sector_taxonomy" TEXT NOT NULL,
    "coverage_pct" DOUBLE PRECISION NOT NULL,
    "missing_docs_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_ma_readiness_scores_f42_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_ma_readiness_scores_f42_team_id_sector__idx" ON "docusend_papermaker_ma_readiness_scores_f42"("team_id", "sector_taxonomy");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f42_team_idempotency" ON "docusend_papermaker_ma_readiness_scores_f42"("team_id", "idempotency_key");
