-- Isolated idempotent PostgreSQL migration for R35-F15 (ci-quality)

-- Batch 4 (R35-F11..R35-F15) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_ci_quality_snapshots_f15" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "suite_name" TEXT NOT NULL,
    "pass_count" INTEGER NOT NULL DEFAULT 0,
    "fail_count" INTEGER NOT NULL DEFAULT 0,
    "idor_fuzz_score" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "p95_latency_ms" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'PASSED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_ci_quality_snapshots_f15_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_ci_quality_snapshots_f15_team_id_suite__idx" ON "docusend_papermaker_ci_quality_snapshots_f15"("team_id", "suite_name");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f15_team_idempotency" ON "docusend_papermaker_ci_quality_snapshots_f15"("team_id", "idempotency_key");
