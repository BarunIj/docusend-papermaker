-- Isolated idempotent PostgreSQL migration for R35-F25 (feature-flags)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_experiment_assignments_f25" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "flag_key" TEXT NOT NULL,
    "subject_key" TEXT NOT NULL,
    "variant" TEXT NOT NULL DEFAULT 'control',
    "rollout_pct" INTEGER NOT NULL DEFAULT 50,
    "bucket_score" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_experiment_assignments_f25_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_experiment_assignments_f25_team_id_flag_idx" ON "docusend_papermaker_experiment_assignments_f25"("team_id", "flag_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f25_team_idempotency" ON "docusend_papermaker_experiment_assignments_f25"("team_id", "idempotency_key");
