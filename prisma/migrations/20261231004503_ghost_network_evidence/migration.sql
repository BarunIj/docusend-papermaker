-- CreateTable
CREATE TABLE "GhostNetworkEvidence" (
    "viewId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "addressTag" TEXT NOT NULL,
    "agentTag" TEXT NOT NULL,
    "networkTag" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "vpn" BOOLEAN NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "auditChecksum" TEXT NOT NULL,

    CONSTRAINT "GhostNetworkEvidence_pkey" PRIMARY KEY ("viewId")
);

-- CreateIndex
CREATE INDEX "GhostNetworkEvidence_teamId_dataroomId_linkId_idx" ON "GhostNetworkEvidence"("teamId", "dataroomId", "linkId");

-- CreateIndex
CREATE INDEX "GhostNetworkEvidence_expiresAt_idx" ON "GhostNetworkEvidence"("expiresAt");

-- AddForeignKey
ALTER TABLE "GhostNetworkEvidence" ADD CONSTRAINT "GhostNetworkEvidence_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
