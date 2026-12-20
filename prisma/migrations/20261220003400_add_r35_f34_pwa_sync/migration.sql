-- Isolated idempotent PostgreSQL migration for R35-F34 (pwa-sync)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_mobile_sync_cursors_f34" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "cursor_token" TEXT NOT NULL,
    "pending_mutations" INTEGER NOT NULL DEFAULT 0,
    "push_subscribed" BOOLEAN NOT NULL DEFAULT false,
    "lighthouse_score" INTEGER NOT NULL DEFAULT 97,
    "status" TEXT NOT NULL DEFAULT 'SYNCED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_mobile_sync_cursors_f34_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_mobile_sync_cursors_f34_team_id_device__idx" ON "docusend_papermaker_mobile_sync_cursors_f34"("team_id", "device_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f34_team_idempotency" ON "docusend_papermaker_mobile_sync_cursors_f34"("team_id", "idempotency_key");
