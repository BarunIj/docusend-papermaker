-- CreateTable
CREATE TABLE "OutboxDelivery" (
    "eventId" TEXT NOT NULL,
    "consumer" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "due" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease" TEXT,
    "deliveredAt" TIMESTAMP(3),

    CONSTRAINT "OutboxDelivery_pkey" PRIMARY KEY ("eventId","consumer")
);

-- CreateIndex
CREATE INDEX "OutboxDelivery_consumer_status_due_idx" ON "OutboxDelivery"("consumer", "status", "due");

-- AddForeignKey
ALTER TABLE "docusend_papermaker_cloudevents_outbox_f13" ADD CONSTRAINT "docusend_papermaker_cloudevents_outbox_f13_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutboxDelivery" ADD CONSTRAINT "OutboxDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "docusend_papermaker_cloudevents_outbox_f13"("id") ON DELETE CASCADE ON UPDATE CASCADE;
