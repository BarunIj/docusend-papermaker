-- Isolated idempotent PostgreSQL migration for R35-F55 (remote-unshare-fence)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_remote_unshare_fence_f55" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "link_id" TEXT NOT NULL,
    "blocked_asns_json" JSONB NOT NULL,
    "allowlist_cidrs_json" JSONB NOT NULL,
    "revoke_latency_ms" INTEGER NOT NULL DEFAULT 18,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_remote_unshare_fence_f55_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_remote_unshare_fence_f55_team_id_link_i_idx" ON "docusend_papermaker_remote_unshare_fence_f55"("team_id", "link_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f55_team_idempotency" ON "docusend_papermaker_remote_unshare_fence_f55"("team_id", "idempotency_key");
