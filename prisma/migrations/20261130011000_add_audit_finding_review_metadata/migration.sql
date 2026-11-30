BEGIN;

-- Add review context to findings without changing previously recorded evidence.
ALTER TABLE "AuditFinding"
    ADD COLUMN "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
    ADD COLUMN "certainty" TEXT NOT NULL DEFAULT 'NEEDS_HUMAN_REVIEW',
    ADD COLUMN "recommendation" TEXT NOT NULL DEFAULT 'Review the cited source evidence.';

-- A human review applies to the exact source versions they examined.
ALTER TABLE "AuditChecklistItem"
    ADD COLUMN "verifiedVersionIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- Keep optional links optional while rejecting references to other workspaces.
ALTER TABLE "FollowUpTask"
    DROP CONSTRAINT "FollowUpTask_investorId_fkey",
    DROP CONSTRAINT "FollowUpTask_dealId_fkey",
    ADD CONSTRAINT "FollowUpTask_investorId_teamId_fkey"
        FOREIGN KEY ("investorId", "teamId") REFERENCES "DealInvestor"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "FollowUpTask_dealId_teamId_fkey"
        FOREIGN KEY ("dealId", "teamId") REFERENCES "Deal"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "IntelligenceNotification"
    DROP CONSTRAINT "IntelligenceNotification_investorId_fkey",
    ADD CONSTRAINT "IntelligenceNotification_investorId_teamId_fkey"
        FOREIGN KEY ("investorId", "teamId") REFERENCES "DealInvestor"("id", "teamId") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
