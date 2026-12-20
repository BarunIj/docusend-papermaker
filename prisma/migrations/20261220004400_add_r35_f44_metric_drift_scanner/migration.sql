-- Isolated idempotent PostgreSQL migration for R35-F44 (metric-drift-scanner)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_metric_drift_scans_f44" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "metric_name" TEXT NOT NULL,
    "source_doc_id" TEXT NOT NULL,
    "comparison_doc_id" TEXT NOT NULL,
    "variance_pct" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CONTRADICTION',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_metric_drift_scans_f44_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_metric_drift_scans_f44_team_id_metric_n_idx" ON "docusend_papermaker_metric_drift_scans_f44"("team_id", "metric_name");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f44_team_idempotency" ON "docusend_papermaker_metric_drift_scans_f44"("team_id", "idempotency_key");
