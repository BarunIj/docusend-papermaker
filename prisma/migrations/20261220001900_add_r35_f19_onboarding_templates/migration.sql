-- Isolated idempotent PostgreSQL migration for R35-F19 (onboarding-templates)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_onboarding_progress_f19" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "template_slug" TEXT NOT NULL,
    "source_system" TEXT NOT NULL DEFAULT 'csv',
    "current_step" INTEGER NOT NULL DEFAULT 1,
    "total_steps" INTEGER NOT NULL DEFAULT 4,
    "imported_items" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_onboarding_progress_f19_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_onboarding_progress_f19_team_id_templat_idx" ON "docusend_papermaker_onboarding_progress_f19"("team_id", "template_slug");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f19_team_idempotency" ON "docusend_papermaker_onboarding_progress_f19"("team_id", "idempotency_key");
