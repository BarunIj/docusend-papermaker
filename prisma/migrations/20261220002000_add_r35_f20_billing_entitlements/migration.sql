-- Isolated idempotent PostgreSQL migration for R35-F20 (billing-entitlements)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_billing_entitlements_f20" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "plan_tier" TEXT NOT NULL DEFAULT 'pro',
    "meter_key" TEXT NOT NULL,
    "quota_limit" INTEGER NOT NULL DEFAULT 1000,
    "used_units" INTEGER NOT NULL DEFAULT 0,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 1,
    "audit_checksum" TEXT NOT NULL,
    "payload_json" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_billing_entitlements_f20_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_billing_entitlements_f20_team_id_meter__idx" ON "docusend_papermaker_billing_entitlements_f20"("team_id", "meter_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "uq_f20_team_idempotency" ON "docusend_papermaker_billing_entitlements_f20"("team_id", "idempotency_key");
