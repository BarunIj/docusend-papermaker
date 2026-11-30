-- Run after migrations with psql -v ON_ERROR_STOP=1 against a test database.
-- The fixtures and changes remain inside this transaction.
BEGIN;

INSERT INTO "Team" ("id", "name", "updatedAt") VALUES
    ('intel-test-team-a', 'Workspace A', CURRENT_TIMESTAMP),
    ('intel-test-team-b', 'Workspace B', CURRENT_TIMESTAMP);

INSERT INTO "Dataroom" ("id", "pId", "teamId", "name", "updatedAt") VALUES
    ('intel-test-room-a', 'dr_intel-test-room-a', 'intel-test-team-a', 'Workspace A room', CURRENT_TIMESTAMP);

INSERT INTO "Deal" ("id", "teamId", "title", "createdById", "updatedAt") VALUES
    ('intel-test-deal-a', 'intel-test-team-a', 'Workspace A deal', 'intel-test-user-a', CURRENT_TIMESTAMP);

INSERT INTO "DealInvestor" ("id", "teamId", "updatedAt") VALUES
    ('intel-test-investor-a', 'intel-test-team-a', CURRENT_TIMESTAMP),
    ('intel-test-investor-b', 'intel-test-team-b', CURRENT_TIMESTAMP);

INSERT INTO "FollowUpTask" ("id", "teamId", "dealId", "investorId", "title", "createdById", "updatedAt") VALUES
    ('intel-test-follow-up', 'intel-test-team-a', 'intel-test-deal-a', 'intel-test-investor-a', 'Follow up', 'intel-test-user-a', CURRENT_TIMESTAMP),
    ('intel-test-standalone', 'intel-test-team-a', NULL, NULL, 'Standalone follow-up', 'intel-test-user-a', CURRENT_TIMESTAMP);

INSERT INTO "EngagementScoreSnapshot" ("id", "teamId", "investorId", "score", "confidence", "result", "fingerprint") VALUES
    ('intel-test-score', 'intel-test-team-a', 'intel-test-investor-a', 42, 'HIGH', '{}', 'intel-test-score-fingerprint');

INSERT INTO "DueDiligenceAudit" ("id", "teamId", "dataroomId", "title", "template", "createdById", "updatedAt") VALUES
    ('intel-test-audit', 'intel-test-team-a', 'intel-test-room-a', 'Review', 'test', 'intel-test-user-a', CURRENT_TIMESTAMP);

INSERT INTO "AuditChecklistItem" ("id", "teamId", "auditId", "title", "category", "updatedAt") VALUES
    ('intel-test-checklist', 'intel-test-team-a', 'intel-test-audit', 'Financial statements', 'test', CURRENT_TIMESTAMP);

INSERT INTO "AuditFinding" ("id", "teamId", "auditId", "severity", "kind", "title", "description", "evidence", "fingerprint", "updatedAt") VALUES
    ('intel-test-finding', 'intel-test-team-a', 'intel-test-audit', 'MEDIUM', 'test', 'Review needed', 'Evidence example', '[]', 'intel-test-finding-fingerprint', CURRENT_TIMESTAMP);

DO $$
DECLARE
    violation TEXT;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM "AuditFinding" WHERE "id" = 'intel-test-finding'
          AND "confidence" = 0 AND "certainty" = 'NEEDS_HUMAN_REVIEW'
          AND "recommendation" = 'Review the cited source evidence.'
    ) THEN
        RAISE EXCEPTION 'Missing initial review context on an audit finding';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "AuditChecklistItem" WHERE "id" = 'intel-test-checklist'
          AND cardinality("verifiedVersionIds") = 0
    ) THEN
        RAISE EXCEPTION 'An unreviewed checklist item must start with no verified versions';
    END IF;

    BEGIN
        INSERT INTO "DealParticipant" ("id", "teamId", "dealId", "investorId") VALUES
            ('intel-test-cross-participant', 'intel-test-team-a', 'intel-test-deal-a', 'intel-test-investor-b');
        RAISE EXCEPTION 'Cross-team deal participation was accepted';
    EXCEPTION WHEN foreign_key_violation THEN
        GET STACKED DIAGNOSTICS violation = CONSTRAINT_NAME;
        IF violation <> 'DealParticipant_investorId_teamId_fkey' THEN RAISE; END IF;
    END;

    BEGIN
        UPDATE "FollowUpTask" SET "investorId" = 'intel-test-investor-b' WHERE "id" = 'intel-test-follow-up';
        RAISE EXCEPTION 'Cross-team task investor assignment was accepted';
    EXCEPTION WHEN foreign_key_violation THEN
        GET STACKED DIAGNOSTICS violation = CONSTRAINT_NAME;
        IF violation <> 'FollowUpTask_investorId_teamId_fkey' THEN RAISE; END IF;
    END;

    BEGIN
        INSERT INTO "FollowUpTask" ("id", "teamId", "dealId", "title", "createdById", "updatedAt") VALUES
            ('intel-test-cross-task', 'intel-test-team-b', 'intel-test-deal-a', 'Cross-team follow-up', 'intel-test-user-b', CURRENT_TIMESTAMP);
        RAISE EXCEPTION 'Cross-team task deal assignment was accepted';
    EXCEPTION WHEN foreign_key_violation THEN
        GET STACKED DIAGNOSTICS violation = CONSTRAINT_NAME;
        IF violation <> 'FollowUpTask_dealId_teamId_fkey' THEN RAISE; END IF;
    END;

    BEGIN
        INSERT INTO "IntelligenceNotification" ("id", "teamId", "investorId", "kind", "title", "body", "dedupeKey") VALUES
            ('intel-test-cross-notification', 'intel-test-team-a', 'intel-test-investor-b', 'test', 'Notification', 'Body', 'intel-test-dedupe');
        RAISE EXCEPTION 'Cross-team investor notification was accepted';
    EXCEPTION WHEN foreign_key_violation THEN
        GET STACKED DIAGNOSTICS violation = CONSTRAINT_NAME;
        IF violation <> 'IntelligenceNotification_investorId_teamId_fkey' THEN RAISE; END IF;
    END;

    BEGIN
        INSERT INTO "EngagementScoreSnapshot" ("id", "teamId", "investorId", "score", "confidence", "result", "fingerprint") VALUES
            ('intel-test-duplicate-score', 'intel-test-team-a', 'intel-test-investor-a', 42, 'HIGH', '{}', 'intel-test-score-fingerprint');
        RAISE EXCEPTION 'Repeated score fingerprint was accepted';
    EXCEPTION WHEN unique_violation THEN
        GET STACKED DIAGNOSTICS violation = CONSTRAINT_NAME;
        IF violation <> 'EngagementScoreSnapshot_investorId_fingerprint_key' THEN RAISE; END IF;
    END;

    DELETE FROM "DueDiligenceAudit" WHERE "id" = 'intel-test-audit';
    IF EXISTS (SELECT 1 FROM "AuditFinding" WHERE "id" = 'intel-test-finding')
       OR EXISTS (SELECT 1 FROM "AuditChecklistItem" WHERE "id" = 'intel-test-checklist') THEN
        RAISE EXCEPTION 'Audit deletion did not remove its stored review data';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "Dataroom" WHERE "id" = 'intel-test-room-a') THEN
        RAISE EXCEPTION 'Audit deletion unexpectedly removed the source room';
    END IF;
END $$;

ROLLBACK;
