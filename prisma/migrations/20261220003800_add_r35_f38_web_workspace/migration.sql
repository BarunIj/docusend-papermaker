-- Isolated idempotent PostgreSQL migration for R35-F38 (web-workspace)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_web_workspace_sessions_f38" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "prefs_json" JSONB NOT NULL,
    "onboarding_done" BOOLEAN NOT NULL DEFAULT false,
    "lcp_ms" INTEGER NOT NULL DEFAULT 820,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_web_workspace_sessions_f38_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_web_workspace_sessions_f38_team_id_user_idx" ON "docusend_papermaker_web_workspace_sessions_f38"("team_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f38_team_idempotency" ON "docusend_papermaker_web_workspace_sessions_f38"("team_id", "idempotency_key");
