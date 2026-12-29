-- Isolated idempotent PostgreSQL migration for R35-F57 (webauthn-stepup-policy)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_webauthn_stepup_f57" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "folder_id" TEXT NOT NULL,
    "require_fido2" BOOLEAN NOT NULL DEFAULT true,
    "sso_domain" TEXT NOT NULL,
    "verify_latency_ms" INTEGER NOT NULL DEFAULT 450,
    "status" TEXT NOT NULL DEFAULT 'ENFORCED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_webauthn_stepup_f57_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_webauthn_stepup_f57_team_id_folder_id_idx" ON "docusend_papermaker_webauthn_stepup_f57"("team_id", "folder_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f57_team_idempotency" ON "docusend_papermaker_webauthn_stepup_f57"("team_id", "idempotency_key");
