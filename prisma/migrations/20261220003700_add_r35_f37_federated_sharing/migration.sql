-- Isolated idempotent PostgreSQL migration for R35-F37 (federated-sharing)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_ecosystem_federation_links_f37" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "partner_org_domain" TEXT NOT NULL,
    "negotiated_caps" JSONB NOT NULL,
    "handshake_latency_ms" INTEGER NOT NULL DEFAULT 24,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_ecosystem_federation_links_f37_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_ecosystem_federation_links_f37_team_id__idx" ON "docusend_papermaker_ecosystem_federation_links_f37"("team_id", "partner_org_domain");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f37_team_idempotency" ON "docusend_papermaker_ecosystem_federation_links_f37"("team_id", "idempotency_key");
