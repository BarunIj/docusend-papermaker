-- Isolated idempotent PostgreSQL migration for R35-F27 (enterprise-scim)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_enterprise_scim_sync_f27" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "idp_protocol" TEXT NOT NULL DEFAULT 'OIDC',
    "external_group_id" TEXT NOT NULL,
    "mapped_role" TEXT NOT NULL DEFAULT 'MEMBER',
    "tuple_count" INTEGER NOT NULL DEFAULT 0,
    "propagation_ms" INTEGER NOT NULL DEFAULT 18,
    "prev_audit_hash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SYNCED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_enterprise_scim_sync_f27_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_enterprise_scim_sync_f27_team_id_extern_idx" ON "docusend_papermaker_enterprise_scim_sync_f27"("team_id", "external_group_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f27_team_idempotency" ON "docusend_papermaker_enterprise_scim_sync_f27"("team_id", "idempotency_key");
