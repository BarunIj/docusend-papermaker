-- Isolated idempotent PostgreSQL migration for R35-F10 (white-label-domains)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f08_state_f08" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "verification_token" TEXT NOT NULL,
    "dns_verified" BOOLEAN NOT NULL DEFAULT false,
    "tls_status" TEXT NOT NULL DEFAULT 'PENDING',
    "isolate_memory_mb" INTEGER NOT NULL DEFAULT 128,
    "isolate_cpu_ms" INTEGER NOT NULL DEFAULT 50,
    "status" TEXT NOT NULL DEFAULT 'PENDING_DNS',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f08_state_f08_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f08_certs" (
    "id" TEXT NOT NULL,
    "domain_id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "fingerprint_sha256" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f08_certs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f08_state_f08_team_id_status_idx" ON "docusend_papermaker_core_f08_state_f08"("team_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f08_team_idempotency" ON "docusend_papermaker_core_f08_state_f08"("team_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f08_team_hostname" ON "docusend_papermaker_core_f08_state_f08"("team_id", "hostname");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f08_certs_team_id_domain_id_idx" ON "docusend_papermaker_f08_certs"("team_id", "domain_id");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "docusend_papermaker_f08_certs" ADD CONSTRAINT "docusend_papermaker_f08_certs_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "docusend_papermaker_core_f08_state_f08"("id") ON DELETE CASCADE ON UPDATE CASCADE;
