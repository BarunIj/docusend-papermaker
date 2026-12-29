-- Isolated idempotent PostgreSQL migration for R35-F31 (sovereign-deploy)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_deployment_release_meta_f31" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "release_tag" TEXT NOT NULL,
    "chart_version" TEXT NOT NULL,
    "air_gapped" BOOLEAN NOT NULL DEFAULT true,
    "boot_latency_sec" INTEGER NOT NULL DEFAULT 42,
    "bundle_sha256" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RECONCILED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_deployment_release_meta_f31_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_deployment_release_meta_f31_team_id_rel_idx" ON "docusend_papermaker_deployment_release_meta_f31"("team_id", "release_tag");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f31_team_idempotency" ON "docusend_papermaker_deployment_release_meta_f31"("team_id", "idempotency_key");
