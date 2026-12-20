-- Isolated idempotent PostgreSQL migration for R35-F11 (telemetry-slo)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_telemetry_slo_windows_f11" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "service_name" TEXT NOT NULL,
    "window_minutes" INTEGER NOT NULL DEFAULT 60,
    "total_traces" INTEGER NOT NULL DEFAULT 0,
    "sampled_traces" INTEGER NOT NULL DEFAULT 0,
    "error_traces" INTEGER NOT NULL DEFAULT 0,
    "high_latency_cnt" INTEGER NOT NULL DEFAULT 0,
    "p95_latency_ms" INTEGER NOT NULL DEFAULT 0,
    "slo_target_pct" DOUBLE PRECISION NOT NULL DEFAULT 99.9,
    "error_budget_pct" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "status" TEXT NOT NULL DEFAULT 'HEALTHY',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_telemetry_slo_windows_f11_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_telemetry_slo_windows_f11_team_id_servi_idx" ON "docusend_papermaker_telemetry_slo_windows_f11"("team_id", "service_name");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f11_team_idempotency" ON "docusend_papermaker_telemetry_slo_windows_f11"("team_id", "idempotency_key");
