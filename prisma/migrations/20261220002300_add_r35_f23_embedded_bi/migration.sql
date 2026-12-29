-- Isolated idempotent PostgreSQL migration for R35-F23 (embedded-bi)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_report_schedules_f23" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dashboard_slug" TEXT NOT NULL,
    "cron_expression" TEXT NOT NULL DEFAULT '0 9 * * 1',
    "jwt_ttl_seconds" INTEGER NOT NULL DEFAULT 300,
    "embed_token_hash" TEXT NOT NULL,
    "render_p95_ms" INTEGER NOT NULL DEFAULT 120,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_report_schedules_f23_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_report_schedules_f23_team_id_dashboard__idx" ON "docusend_papermaker_report_schedules_f23"("team_id", "dashboard_slug");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f23_team_idempotency" ON "docusend_papermaker_report_schedules_f23"("team_id", "idempotency_key");
