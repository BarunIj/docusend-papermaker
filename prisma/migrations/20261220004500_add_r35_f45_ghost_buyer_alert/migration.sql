-- Isolated idempotent PostgreSQL migration for R35-F45 (ghost-buyer-alert)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_ghost_buyer_alerts_f45" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "dataroom_id" TEXT NOT NULL,
    "asn_confidence" DOUBLE PRECISION NOT NULL,
    "alert_latency_min" INTEGER NOT NULL DEFAULT 4,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_ghost_buyer_alerts_f45_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_ghost_buyer_alerts_f45_team_id_dataroom_idx" ON "docusend_papermaker_ghost_buyer_alerts_f45"("team_id", "dataroom_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f45_team_idempotency" ON "docusend_papermaker_ghost_buyer_alerts_f45"("team_id", "idempotency_key");
