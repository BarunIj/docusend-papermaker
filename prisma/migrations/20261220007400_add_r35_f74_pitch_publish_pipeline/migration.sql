-- Isolated idempotent PostgreSQL migration for R35-F74 (pitch-publish-pipeline)

-- CreateTable
CREATE TABLE IF NOT EXISTS "PitchPublishPipeline" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "linkSlug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "sourceTool" TEXT NOT NULL DEFAULT 'PRESENTON',
    "status" TEXT NOT NULL DEFAULT 'PUBLISHED',
    "activeRevision" INTEGER NOT NULL DEFAULT 1,
    "bundleChecksumHex" TEXT NOT NULL,
    "teaserSummary" TEXT NOT NULL,
    "revisionHistoryJson" JSONB NOT NULL DEFAULT '[]',
    "idempotencyKey" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PitchPublishPipeline_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PitchPublishUsageEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "pipelineId" TEXT,
    "actorId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "units" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "eventHash" TEXT NOT NULL,
    "metadataJson" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PitchPublishUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PitchPublishPipeline_teamId_status_idx" ON "PitchPublishPipeline"("teamId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PitchPublishPipeline_teamId_dataroomId_idx" ON "PitchPublishPipeline"("teamId", "dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PitchPublishPipeline_teamId_linkSlug_key" ON "PitchPublishPipeline"("teamId", "linkSlug");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PitchPublishPipeline_teamId_idempotencyKey_key" ON "PitchPublishPipeline"("teamId", "idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PitchPublishUsageEvent_teamId_createdAt_idx" ON "PitchPublishUsageEvent"("teamId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PitchPublishUsageEvent_teamId_idempotencyKey_key" ON "PitchPublishUsageEvent"("teamId", "idempotencyKey");

-- AddForeignKey
DO $$
BEGIN
  ALTER TABLE "PitchPublishUsageEvent" ADD CONSTRAINT "PitchPublishUsageEvent_pipelineId_fkey" FOREIGN KEY ("pipelineId") REFERENCES "PitchPublishPipeline"("id") ON DELETE CASCADE ON UPDATE CASCADE;
