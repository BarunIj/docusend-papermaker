-- CreateTable
CREATE TABLE "GranularRebacDelivery" (
    "seq" BIGSERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "policyKey" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "trace" TEXT NOT NULL,
    "auditChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lease" TEXT,
    "receipt" TEXT,
    "deadAt" TIMESTAMP(3),

    CONSTRAINT "GranularRebacDelivery_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "GranularRebacDelivery_id_key" ON "GranularRebacDelivery"("id");

-- CreateIndex
CREATE INDEX "GranularRebacDelivery_teamId_receipt_deadAt_seq_idx" ON "GranularRebacDelivery"("teamId", "receipt", "deadAt", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "GranularRebacDelivery_teamId_target_revision_key" ON "GranularRebacDelivery"("teamId", "target", "revision");

-- AddForeignKey
ALTER TABLE "GranularRebacDelivery" ADD CONSTRAINT "GranularRebacDelivery_teamId_policyKey_fkey" FOREIGN KEY ("teamId", "policyKey") REFERENCES "docusend_papermaker_core_f07_state_f07"("team_id", "idempotency_key") ON DELETE CASCADE ON UPDATE CASCADE;
