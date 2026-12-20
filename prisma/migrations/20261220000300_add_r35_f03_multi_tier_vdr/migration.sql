-- Isolated idempotent PostgreSQL migration for R35-F03 (multi-tier-vdr)

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_core_f03_state_f03" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tierLevel" "VdrTierLevel" NOT NULL DEFAULT 'TIER_1',
    "status" "VdrRoomStatus" NOT NULL DEFAULT 'ACTIVE',
    "lamportClock" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "auditChecksum" TEXT NOT NULL,
    "payloadJson" JSONB NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "docusend_papermaker_core_f03_state_f03_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "docusend_papermaker_f03_delta_snapshots" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "lamportClock" INTEGER NOT NULL,
    "vectorClockJson" JSONB NOT NULL,
    "deltaJson" JSONB NOT NULL,
    "compacted" BOOLEAN NOT NULL DEFAULT false,
    "auditChecksum" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "docusend_papermaker_f03_delta_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_core_f03_state_f03_teamId_status_idx" ON "docusend_papermaker_core_f03_state_f03"("teamId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "docusend_papermaker_core_f03_state_f03_teamId_idempotencyKe_key" ON "docusend_papermaker_core_f03_state_f03"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "docusend_papermaker_f03_delta_snapshots_teamId_roomId_lampo_idx" ON "docusend_papermaker_f03_delta_snapshots"("teamId", "roomId", "lamportClock");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_f03_delta_snapshots" ADD CONSTRAINT "docusend_papermaker_f03_delta_snapshots_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "docusend_papermaker_core_f03_state_f03"("id") ON DELETE CASCADE ON UPDATE CASCADE;
