-- Isolated idempotent PostgreSQL migration for R35-F59 (dual-custody-release)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_dual_custody_release_f59" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "folder_id" TEXT NOT NULL,
    "required_quorum" INTEGER NOT NULL DEFAULT 2,
    "approvals_json" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_dual_custody_release_f59_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_dual_custody_release_f59_team_id_folder_idx" ON "docusend_papermaker_dual_custody_release_f59"("team_id", "folder_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f59_team_idempotency" ON "docusend_papermaker_dual_custody_release_f59"("team_id", "idempotency_key");
