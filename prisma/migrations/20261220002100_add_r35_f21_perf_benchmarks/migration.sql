-- Isolated idempotent PostgreSQL migration for R35-F21 (perf-benchmarks)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_perf_benchmark_runs_f21" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "route_key" TEXT NOT NULL,
    "cache_strategy" TEXT NOT NULL DEFAULT 'SINGLEFLIGHT_LRU',
    "baseline_p95_ms" INTEGER NOT NULL,
    "optimized_p95_ms" INTEGER NOT NULL,
    "reduction_pct" DOUBLE PRECISION NOT NULL,
    "cache_hit_ratio" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_perf_benchmark_runs_f21_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_perf_benchmark_runs_f21_team_id_route_k_idx" ON "docusend_papermaker_perf_benchmark_runs_f21"("team_id", "route_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f21_team_idempotency" ON "docusend_papermaker_perf_benchmark_runs_f21"("team_id", "idempotency_key");
