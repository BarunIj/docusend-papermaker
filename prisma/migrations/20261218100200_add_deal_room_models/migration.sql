-- CreateTable
CREATE TABLE IF NOT EXISTS "DealRoom" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "documensoTemplateId" TEXT,
    "stripeAccountId" TEXT,
    "calComBookingUrl" TEXT,
    "packagesJson" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DealRoom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DealRoomSession" (
    "id" TEXT NOT NULL,
    "dealRoomId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "buyerEmail" TEXT NOT NULL,
    "buyerName" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'VIEWED',
    "selectedPackageId" TEXT,
    "quotedAmountCents" INTEGER,
    "signatureEnvelopeId" TEXT,
    "signedAt" TIMESTAMP(3),
    "paymentIntentId" TEXT,
    "paidAt" TIMESTAMP(3),
    "bookingId" TEXT,
    "bookedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DealRoomSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DealRoomStageEvent" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "metadataJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DealRoomStageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DealRoom_slug_key" ON "DealRoom"("slug");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "deal_room_team_idx" ON "DealRoom"("teamId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "deal_sess_team_stage_idx" ON "DealRoomSession"("teamId", "stage");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "deal_sess_room_email_uq" ON "DealRoomSession"("dealRoomId", "buyerEmail");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DealRoomStageEvent_idempotencyKey_key" ON "DealRoomStageEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "deal_evt_sess_idx" ON "DealRoomStageEvent"("sessionId");
