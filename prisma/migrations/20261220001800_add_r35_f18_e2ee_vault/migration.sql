-- Isolated idempotent PostgreSQL migration for R35-F18 (e2ee-vault)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_security_audit_ledger_f18" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "vault_id" TEXT NOT NULL,
    "key_wrap_algo" TEXT NOT NULL DEFAULT 'AES-256-GCM',
    "ciphertext_hash" TEXT NOT NULL,
    "rebac_decision" TEXT NOT NULL DEFAULT 'ALLOW',
    "actor_principal" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SEALED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_security_audit_ledger_f18_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_security_audit_ledger_f18_team_id_vault_idx" ON "docusend_papermaker_security_audit_ledger_f18"("team_id", "vault_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f18_team_idempotency" ON "docusend_papermaker_security_audit_ledger_f18"("team_id", "idempotency_key");
