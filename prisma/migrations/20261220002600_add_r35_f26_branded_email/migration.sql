-- Isolated idempotent PostgreSQL migration for R35-F26 (branded-email)

-- Batch 7 (R35-F26..R35-F30) Idempotent Prisma Migration
-- Generated via prisma migrate diff --from-schema-datamodel HEAD --to-schema-datamodel working-tree

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_comms_delivery_log_f26" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "sender_domain" TEXT NOT NULL,
    "recipient_email" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'OUTBOUND',
    "dkim_signature" TEXT NOT NULL,
    "enqueue_ms" INTEGER NOT NULL DEFAULT 45,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_comms_delivery_log_f26_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_comms_delivery_log_f26_team_id_sender_d_idx" ON "docusend_papermaker_comms_delivery_log_f26"("team_id", "sender_domain");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f26_team_idempotency" ON "docusend_papermaker_comms_delivery_log_f26"("team_id", "idempotency_key");
