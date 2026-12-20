-- Isolated idempotent PostgreSQL migration for R35-F65 (deal-portal-cname-ssl)

-- Batch 14 (R35-F61..R35-F65) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_deal_portal_ssl_f65" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "cname_target" TEXT NOT NULL,
    "tls_version" TEXT NOT NULL DEFAULT 'TLSv1.3',
    "hsts_enabled" BOOLEAN NOT NULL DEFAULT true,
    "verify_latency_sec" INTEGER NOT NULL DEFAULT 35,
    "status" TEXT NOT NULL DEFAULT 'PENDING_DNS',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_deal_portal_ssl_f65_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_deal_portal_ssl_f65_team_id_hostname_idx" ON "docusend_papermaker_deal_portal_ssl_f65"("team_id", "hostname");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f65_team_idempotency" ON "docusend_papermaker_deal_portal_ssl_f65"("team_id", "idempotency_key");
