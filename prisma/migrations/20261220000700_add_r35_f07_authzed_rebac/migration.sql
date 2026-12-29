-- Isolated idempotent PostgreSQL migration for R35-F07 (authzed-rebac)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_reliability_incidents_f09" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "zed_token" TEXT NOT NULL,
    "object_type" TEXT NOT NULL,
    "object_id" TEXT NOT NULL,
    "subject_id" TEXT NOT NULL,
    "relation" TEXT NOT NULL,
    "isolation_decision" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VERIFIED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_reliability_incidents_f09_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f09_outbox" (
    "id" TEXT NOT NULL,
    "incident_id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "delivered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f09_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_reliability_incidents_f09_team_id_statu_idx" ON "docusend_papermaker_reliability_incidents_f09"("team_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f09_team_idempotency" ON "docusend_papermaker_reliability_incidents_f09"("team_id", "idempotency_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f09_outbox_team_id_incident_id_idx" ON "docusend_papermaker_f09_outbox"("team_id", "incident_id");

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "docusend_papermaker_f09_outbox" ADD CONSTRAINT "docusend_papermaker_f09_outbox_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "docusend_papermaker_reliability_incidents_f09"("id") ON DELETE CASCADE ON UPDATE CASCADE;
