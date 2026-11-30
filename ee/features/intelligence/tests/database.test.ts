import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { PagesRouterTeamContext } from "@/lib/api/auth/with-session-team";

test("intelligence runs on migrated PostgreSQL with fixture-only document storage", async () => {
  assert.equal(
    process.env.INTELLIGENCE_DB_TEST,
    "1",
    "Run only against a disposable, migrated test database.",
  );
  const { default: prisma } = await import("@/lib/prisma");
  const { mutateAudit, auditView } =
    await import("../../due-diligence/api/service");
  const { processAudit } =
    await import("../../due-diligence/jobs/process-audit");
  const { auditReportCsv } = await import("../../due-diligence/reports/export");
  const { recordAuditVersionChange } =
    await import("../../due-diligence/api/version-change");
  const { getIntelligenceDashboard, performDealAction } =
    await import("../../deal-intelligence/lib/server");
  const suffix = randomUUID();
  const teamId = `intelligence-test-${suffix}`;
  const userId = `test-member-${suffix}`;
  const roomId = `test-room-${suffix}`;
  const sourceHost = "intelligence-fixtures.public.blob.vercel-storage.com";
  const originalFetch = globalThis.fetch;
  const storage = new Map<string, string>();
  globalThis.fetch = async (input) => {
    const uri = input instanceof Request ? input.url : String(input);
    const fixture = storage.get(uri);
    assert.notEqual(
      fixture,
      undefined,
      "The database suite does not call external services.",
    );
    return new Response(fixture);
  };
  const ctx = {
    teamId,
    userId,
    role: "ADMIN",
    permissions: new Set(["datarooms.read", "datarooms.write"]),
  } as PagesRouterTeamContext;
  try {
    await prisma.team.create({
      data: { id: teamId, name: "Intelligence test workspace" },
    });
    await prisma.user.create({
      data: { id: userId, email: `member-${suffix}@example.test` },
    });
    await prisma.userTeam.create({ data: { teamId, userId, role: "ADMIN" } });
    await prisma.dataroom.create({
      data: {
        id: roomId,
        pId: `dr_${suffix}`,
        name: "Fixture data room",
        teamId,
      },
    });
    const documents = await Promise.all(
      [1000000, 800000].map(async (revenue, index) => {
        const id = `test-doc-${suffix}-${index}`;
        const file = `https://${sourceHost}/${teamId}/${id}/financial-statement.csv`;
        storage.set(
          file,
          `Type,Financial statements\nCompany,Example Corp\nReporting period,FY2025\nCurrency,USD\nRevenue,USD ${revenue}\n`,
        );
        return prisma.document.create({
          data: {
            id,
            teamId,
            name: `Financial statements ${index + 1}`,
            file,
            type: "sheet",
            contentType: "text/csv",
            datarooms: { create: { dataroomId: roomId } },
            versions: {
              create: {
                file,
                contentType: "text/csv",
                versionNumber: 1,
                isPrimary: true,
              },
            },
          },
        });
      }),
    );

    const result = await mutateAudit(ctx, roomId, {
      action: "start",
      title: "Fixture review",
      template: "FINANCIAL_REVIEW",
    });
    assert.ok("audit" in result && result.audit);
    const auditId = result.audit.id;
    assert.equal((await processAudit(auditId)).status, "COMPLETED");
    assert.equal((await processAudit(auditId)).status, "SKIPPED");
    const review = await auditView(teamId, roomId, auditId);
    assert.equal(review.documents.length, 2);
    const discrepancy = review.findings.find(
      (item) => item.kind === "CONFLICTING_FACTS",
    );
    assert.ok(discrepancy);
    assert.equal(discrepancy.certainty, "POSSIBLE_INCONSISTENCY");
    assert.ok(Array.isArray(discrepancy.evidence));
    assert.equal(discrepancy.evidence.length, 2);
    const inventoryCsv = auditReportCsv({
      auditId,
      title: "Fixture review",
      generatedAt: new Date().toISOString(),
      documents: review.documents.map((item) => ({
        documentId: item.documentId,
        documentName: item.name,
        versionId: item.versionId,
      })),
      checklist: [],
      findings: [],
      readiness: review.audit!.readiness,
    });
    assert.match(inventoryCsv, /Financial statements 2/);
    await assert.rejects(
      auditView("other-team", roomId, auditId),
      /Data room not found/,
    );

    const requirement = review.checklist.find(
      (item) => item.category === "FINANCIAL_STATEMENTS",
    );
    const original = review.documents.find(
      (item) => item.documentId === documents[0].id,
    );
    assert.ok(requirement && original);
    await mutateAudit(ctx, roomId, {
      action: "updateChecklist",
      auditId,
      itemId: requirement.id,
      status: "VERIFIED_BY_REVIEWER",
      matchedDocumentIds: [original.documentId],
      resolution: "Reviewed the specified fixture version.",
    });
    const verified = await auditView(teamId, roomId, auditId);
    assert.deepEqual(
      verified.checklist.find((item) => item.id === requirement.id)
        ?.verifiedVersionIds,
      [original.versionId],
    );
    await mutateAudit(ctx, roomId, {
      action: "updateSettings",
      auditId,
      externalAiEnabled: false,
      notifyVersionChanges: true,
      provider: "openai",
      tokenBudget: 4000,
      reason: "Notify this workspace about changes to the reviewed version.",
    });
    const file = `https://${sourceHost}/${teamId}/${original.documentId}/replacement.csv`;
    storage.set(
      file,
      "Type,Financial statements\nCompany,Example Corp\nReporting period,FY2025\nCurrency,USD\nRevenue,USD 800000\n",
    );
    const replacement = await prisma.$transaction(async (tx) => {
      await tx.documentVersion.update({
        where: { id: original.versionId },
        data: { isPrimary: false },
      });
      const version = await tx.documentVersion.create({
        data: {
          documentId: original.documentId,
          versionNumber: 2,
          contentType: "text/csv",
          file,
          isPrimary: true,
        },
      });
      await recordAuditVersionChange(
        tx,
        teamId,
        original.documentId,
        version.id,
      );
      return version;
    });
    assert.equal(
      await prisma.intelligenceNotification.count({
        where: { teamId, kind: "AUDIT_DOCUMENT_REPLACED" },
      }),
      1,
    );
    const comparison = await mutateAudit(ctx, roomId, {
      action: "compare",
      auditId,
      documentId: original.documentId,
      oldVersionId: original.versionId,
      newVersionId: replacement.id,
    });
    assert.ok(
      "comparison" in comparison &&
        comparison.comparison &&
        comparison.comparison.changes.length > 0,
    );
    const afterReplacement = await auditView(teamId, roomId, auditId);
    assert.equal(
      afterReplacement.findings.find((item) => item.id === discrepancy.id)
        ?.stale,
      true,
    );
    assert.deepEqual(
      afterReplacement.checklist.find((item) => item.id === requirement.id)
        ?.verifiedVersionIds,
      [],
    );
    await mutateAudit(ctx, roomId, { action: "retry", auditId });
    assert.equal((await processAudit(auditId)).status, "COMPLETED");
    const refreshed = await auditView(teamId, roomId, auditId);
    assert.equal(
      refreshed.findings.filter(
        (item) => item.kind === "CONFLICTING_FACTS" && !item.stale,
      ).length,
      0,
    );

    const link = await prisma.link.create({
      data: { teamId, documentId: documents[0].id },
    });
    const viewerEmail = `verified-${suffix}@example.test`;
    await prisma.view.createMany({
      data: [
        {
          teamId,
          linkId: link.id,
          documentId: documents[0].id,
          viewerEmail,
          verified: true,
        },
        { teamId, linkId: link.id, documentId: documents[0].id },
        {
          teamId,
          linkId: link.id,
          documentId: documents[0].id,
          viewerEmail,
          verified: false,
        },
      ],
    });
    const now = new Date();
    const dashboard = await getIntelligenceDashboard(teamId, {
      refresh: true,
      userId,
      now,
    });
    assert.equal(dashboard.investors.length, 1);
    assert.equal(dashboard.investors[0].email, viewerEmail);
    assert.equal(dashboard.investors[0].views, 1);
    assert.equal(dashboard.metrics.anonymousViews, 1);
    assert.equal(dashboard.metrics.unverifiedViews, 1);
    assert.equal(
      await prisma.engagementScoreSnapshot.count({ where: { teamId } }),
      1,
    );
    await getIntelligenceDashboard(teamId, { refresh: true, userId, now });
    assert.equal(
      await prisma.engagementScoreSnapshot.count({ where: { teamId } }),
      1,
    );
    await performDealAction(teamId, userId, {
      action: "createDeal",
      title: "Fixture deal",
      dataroomId: roomId,
      investorIds: [dashboard.investors[0].id],
    });
    await performDealAction(teamId, userId, {
      action: "addNote",
      investorId: dashboard.investors[0].id,
      body: "Internal fixture note",
    });
    const withDeal = await getIntelligenceDashboard(teamId, { now });
    assert.equal(withDeal.deals[0].dataroomId, roomId);
    assert.equal(withDeal.deals[0].audit?.id, auditId);
    assert.deepEqual(withDeal.deals[0].investorIds, [
      dashboard.investors[0].id,
    ]);
    assert.equal(withDeal.investors[0].notes[0].body, "Internal fixture note");
  } finally {
    globalThis.fetch = originalFetch;
    await prisma.team.deleteMany({ where: { id: teamId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  }
});
