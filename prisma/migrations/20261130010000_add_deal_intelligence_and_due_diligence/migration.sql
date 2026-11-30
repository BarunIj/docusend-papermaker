-- Additive internal intelligence records; existing customer data and versions are untouched.
-- Validated from the Prisma DMMF using official schema WASM.
BEGIN;

-- CreateTable
CREATE TABLE "DealIntelligenceSettings" (
    "teamId" TEXT NOT NULL,
    "weights" JSONB NOT NULL DEFAULT '{}',
    "stages" TEXT[] DEFAULT ARRAY['New', 'Contacted', 'Engaged', 'Follow-up Required', 'Meeting Scheduled', 'Due Diligence', 'Decision Pending', 'Closed']::TEXT[],
    "settings" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DealIntelligenceSettings_pkey" PRIMARY KEY ("teamId")
);

-- CreateTable
CREATE TABLE "Deal" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'New',
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Deal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DealInvestor" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "viewerId" TEXT,
    "displayName" TEXT,
    "email" TEXT,
    "stage" TEXT NOT NULL DEFAULT 'New',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "assigneeId" TEXT,
    "followUpAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DealInvestor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DealParticipant" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dealId" TEXT NOT NULL,
    "investorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DealParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvestorNote" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "investorId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvestorNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EngagementScoreSnapshot" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "investorId" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "confidence" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EngagementScoreSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpTask" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "investorId" TEXT,
    "dealId" TEXT,
    "title" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "assigneeId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FollowUpTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntelligenceNotification" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "investorId" TEXT,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IntelligenceNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DueDiligenceAudit" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "dataroomId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "cancelRequested" BOOLEAN NOT NULL DEFAULT false,
    "leaseToken" TEXT,
    "heartbeatAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "readiness" JSONB,
    "baseline" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "DueDiligenceAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditDocument" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "documentName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "contentHash" TEXT,
    "extraction" JSONB,
    "classification" JSONB,
    "facts" JSONB,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AuditDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditChecklistItem" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'MISSING',
    "matchedDocumentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "exclusionApproved" BOOLEAN NOT NULL DEFAULT false,
    "assigneeId" TEXT,
    "dueAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AuditChecklistItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditFinding" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "evidence" JSONB NOT NULL,
    "sourceVersionIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fingerprint" TEXT NOT NULL,
    "assigneeId" TEXT,
    "resolution" TEXT,
    "stale" BOOLEAN NOT NULL DEFAULT false,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AuditFinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditComparison" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "oldVersionId" TEXT NOT NULL,
    "newVersionId" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AuditComparison_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntelligenceReviewDecision" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "findingId" TEXT,
    "checklistItemId" TEXT,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IntelligenceReviewDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntelligenceRateLimit" (
    "id" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IntelligenceRateLimit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Deal_id_teamId_key" ON "Deal"("id", "teamId");

-- CreateIndex
CREATE INDEX "Deal_teamId_stage_updatedAt_idx" ON "Deal"("teamId", "stage", "updatedAt");

-- CreateIndex
CREATE INDEX "Deal_dataroomId_idx" ON "Deal"("dataroomId");

-- CreateIndex
CREATE UNIQUE INDEX "DealInvestor_viewerId_key" ON "DealInvestor"("viewerId");

-- CreateIndex
CREATE UNIQUE INDEX "DealInvestor_id_teamId_key" ON "DealInvestor"("id", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "DealInvestor_teamId_email_key" ON "DealInvestor"("teamId", "email");

-- CreateIndex
CREATE INDEX "DealInvestor_teamId_stage_idx" ON "DealInvestor"("teamId", "stage");

-- CreateIndex
CREATE INDEX "DealInvestor_teamId_assigneeId_followUpAt_idx" ON "DealInvestor"("teamId", "assigneeId", "followUpAt");

-- CreateIndex
CREATE UNIQUE INDEX "DealParticipant_dealId_investorId_key" ON "DealParticipant"("dealId", "investorId");

-- CreateIndex
CREATE INDEX "DealParticipant_teamId_investorId_idx" ON "DealParticipant"("teamId", "investorId");

-- CreateIndex
CREATE INDEX "InvestorNote_teamId_investorId_createdAt_idx" ON "InvestorNote"("teamId", "investorId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EngagementScoreSnapshot_investorId_fingerprint_key" ON "EngagementScoreSnapshot"("investorId", "fingerprint");

-- CreateIndex
CREATE INDEX "EngagementScoreSnapshot_teamId_createdAt_idx" ON "EngagementScoreSnapshot"("teamId", "createdAt");

-- CreateIndex
CREATE INDEX "FollowUpTask_teamId_completedAt_dueAt_idx" ON "FollowUpTask"("teamId", "completedAt", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "IntelligenceNotification_teamId_dedupeKey_key" ON "IntelligenceNotification"("teamId", "dedupeKey");

-- CreateIndex
CREATE INDEX "IntelligenceNotification_teamId_readAt_createdAt_idx" ON "IntelligenceNotification"("teamId", "readAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DueDiligenceAudit_id_teamId_key" ON "DueDiligenceAudit"("id", "teamId");

-- CreateIndex
CREATE INDEX "DueDiligenceAudit_teamId_dataroomId_createdAt_idx" ON "DueDiligenceAudit"("teamId", "dataroomId", "createdAt");

-- CreateIndex
CREATE INDEX "DueDiligenceAudit_status_updatedAt_idx" ON "DueDiligenceAudit"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AuditDocument_auditId_versionId_key" ON "AuditDocument"("auditId", "versionId");

-- CreateIndex
CREATE INDEX "AuditDocument_teamId_documentId_versionId_idx" ON "AuditDocument"("teamId", "documentId", "versionId");

-- CreateIndex
CREATE INDEX "AuditDocument_auditId_status_idx" ON "AuditDocument"("auditId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AuditChecklistItem_id_teamId_key" ON "AuditChecklistItem"("id", "teamId");

-- CreateIndex
CREATE INDEX "AuditChecklistItem_teamId_auditId_status_idx" ON "AuditChecklistItem"("teamId", "auditId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AuditFinding_id_teamId_key" ON "AuditFinding"("id", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "AuditFinding_auditId_fingerprint_key" ON "AuditFinding"("auditId", "fingerprint");

-- CreateIndex
CREATE INDEX "AuditFinding_teamId_auditId_severity_status_idx" ON "AuditFinding"("teamId", "auditId", "severity", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AuditComparison_auditId_oldVersionId_newVersionId_key" ON "AuditComparison"("auditId", "oldVersionId", "newVersionId");

-- CreateIndex
CREATE INDEX "AuditComparison_teamId_auditId_idx" ON "AuditComparison"("teamId", "auditId");

-- CreateIndex
CREATE INDEX "IntelligenceReviewDecision_teamId_auditId_createdAt_idx" ON "IntelligenceReviewDecision"("teamId", "auditId", "createdAt");

-- CreateIndex
CREATE INDEX "IntelligenceRateLimit_expiresAt_idx" ON "IntelligenceRateLimit"("expiresAt");

-- AddForeignKey
ALTER TABLE "DealIntelligenceSettings" ADD CONSTRAINT "DealIntelligenceSettings_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deal" ADD CONSTRAINT "Deal_dataroomId_fkey" FOREIGN KEY ("dataroomId") REFERENCES "Dataroom"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealInvestor" ADD CONSTRAINT "DealInvestor_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealInvestor" ADD CONSTRAINT "DealInvestor_viewerId_fkey" FOREIGN KEY ("viewerId") REFERENCES "Viewer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealParticipant" ADD CONSTRAINT "DealParticipant_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealParticipant" ADD CONSTRAINT "DealParticipant_dealId_teamId_fkey" FOREIGN KEY ("dealId", "teamId") REFERENCES "Deal"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DealParticipant" ADD CONSTRAINT "DealParticipant_investorId_teamId_fkey" FOREIGN KEY ("investorId", "teamId") REFERENCES "DealInvestor"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestorNote" ADD CONSTRAINT "InvestorNote_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvestorNote" ADD CONSTRAINT "InvestorNote_investorId_teamId_fkey" FOREIGN KEY ("investorId", "teamId") REFERENCES "DealInvestor"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EngagementScoreSnapshot" ADD CONSTRAINT "EngagementScoreSnapshot_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EngagementScoreSnapshot" ADD CONSTRAINT "EngagementScoreSnapshot_investorId_teamId_fkey" FOREIGN KEY ("investorId", "teamId") REFERENCES "DealInvestor"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpTask" ADD CONSTRAINT "FollowUpTask_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpTask" ADD CONSTRAINT "FollowUpTask_investorId_fkey" FOREIGN KEY ("investorId") REFERENCES "DealInvestor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUpTask" ADD CONSTRAINT "FollowUpTask_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntelligenceNotification" ADD CONSTRAINT "IntelligenceNotification_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntelligenceNotification" ADD CONSTRAINT "IntelligenceNotification_investorId_fkey" FOREIGN KEY ("investorId") REFERENCES "DealInvestor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DueDiligenceAudit" ADD CONSTRAINT "DueDiligenceAudit_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DueDiligenceAudit" ADD CONSTRAINT "DueDiligenceAudit_dataroomId_fkey" FOREIGN KEY ("dataroomId") REFERENCES "Dataroom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDocument" ADD CONSTRAINT "AuditDocument_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditDocument" ADD CONSTRAINT "AuditDocument_auditId_teamId_fkey" FOREIGN KEY ("auditId", "teamId") REFERENCES "DueDiligenceAudit"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditChecklistItem" ADD CONSTRAINT "AuditChecklistItem_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditChecklistItem" ADD CONSTRAINT "AuditChecklistItem_auditId_teamId_fkey" FOREIGN KEY ("auditId", "teamId") REFERENCES "DueDiligenceAudit"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditFinding" ADD CONSTRAINT "AuditFinding_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditFinding" ADD CONSTRAINT "AuditFinding_auditId_teamId_fkey" FOREIGN KEY ("auditId", "teamId") REFERENCES "DueDiligenceAudit"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditComparison" ADD CONSTRAINT "AuditComparison_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditComparison" ADD CONSTRAINT "AuditComparison_auditId_teamId_fkey" FOREIGN KEY ("auditId", "teamId") REFERENCES "DueDiligenceAudit"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntelligenceReviewDecision" ADD CONSTRAINT "IntelligenceReviewDecision_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntelligenceReviewDecision" ADD CONSTRAINT "IntelligenceReviewDecision_auditId_teamId_fkey" FOREIGN KEY ("auditId", "teamId") REFERENCES "DueDiligenceAudit"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
