BEGIN;
-- DropForeignKey
ALTER TABLE "CapTableSandboxUsageEvent" DROP CONSTRAINT "CapTableSandboxUsageEvent_modelId_fkey";

-- CreateIndex
CREATE UNIQUE INDEX "CapTableSandboxModel_id_teamId_key" ON "CapTableSandboxModel"("id", "teamId");

-- CreateIndex
CREATE INDEX "CapTableSandboxUsageEvent_teamId_modelId_createdAt_idx" ON "CapTableSandboxUsageEvent"("teamId", "modelId", "createdAt");

-- AddForeignKey
ALTER TABLE "CapTableSandboxUsageEvent" ADD CONSTRAINT "CapTableSandboxUsageEvent_modelId_teamId_fkey" FOREIGN KEY ("modelId", "teamId") REFERENCES "CapTableSandboxModel"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;
COMMIT;
