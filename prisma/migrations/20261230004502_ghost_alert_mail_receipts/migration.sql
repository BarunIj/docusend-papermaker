-- AlterTable
ALTER TABLE "GhostDigestSchedule" ADD COLUMN     "emailConsent" TEXT;

-- CreateTable
CREATE TABLE "GhostAlertMailReceipt" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "providerId" TEXT NOT NULL,
    "auditChecksum" TEXT NOT NULL,

    CONSTRAINT "GhostAlertMailReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GhostAlertMailReceipt_teamId_sentAt_idx" ON "GhostAlertMailReceipt"("teamId", "sentAt");

-- AddForeignKey
ALTER TABLE "GhostAlertMailReceipt" ADD CONSTRAINT "GhostAlertMailReceipt_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
