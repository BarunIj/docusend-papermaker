import {
  handleDeleteVersionDiffOverlay,
  handleGetVersionDiffOverlay,
  handlePatchVersionDiffOverlay,
  handlePostVersionDiffOverlay,
} from "@/app/api/v2/docusend_papermaker/version-diff-overlay/handlers";
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthDependencies } from "@/lib/api/v2/docusend-auth";
import {
  signVersionDiffChecksum,
  verifyVersionDiffChecksum,
} from "@/lib/version-diff-overlay/crypto";
import {
  type CreateVersionDiffRepoInput,
  PrismaVersionDiffOverlayRepository,
  type VersionDiffOverlayPrismaClient,
} from "@/lib/version-diff-overlay/repository";
import { VersionDiffOverlayService } from "@/lib/version-diff-overlay/service";
import type { VersionDiffOverlayRecord } from "@/lib/version-diff-overlay/types";

const TEST_SECRET = "test-diff-secret-0123456789abcdef0123456789abcdef";

function makeFakePrisma() {
  const rows: VersionDiffOverlayRecord[] = [];
  let seq = 1;
  const calls: string[] = [];

  const client: VersionDiffOverlayPrismaClient = {
    versionDiffOverlay: {
      async findUnique({ where }) {
        calls.push("findUnique");
        const { teamId, idempotencyKey } = where.teamId_idempotencyKey;
        return (
          rows.find(
            (r) => r.teamId === teamId && r.idempotencyKey === idempotencyKey,
          ) ?? null
        );
      },
      async findFirst({ where }) {
        calls.push("findFirst");
        return (
          rows.find((r) => r.teamId === where.teamId && r.id === where.id) ??
          null
        );
      },
      async findMany({ where, take }) {
        calls.push("findMany");
        return rows
          .filter(
            (r) =>
              r.teamId === where.teamId &&
              (!where.documentId || r.documentId === where.documentId),
          )
          .slice(0, take);
      },
      async create({
        data,
      }: {
        data: CreateVersionDiffRepoInput & { version: number };
      }) {
        calls.push("create");
        const now = new Date();
        const rec: VersionDiffOverlayRecord = {
          id: `diff_${seq++}`,
          ...data,
          createdAt: now,
          updatedAt: now,
        };
        rows.push(rec);
        return rec;
      },
      async updateMany({ where, data }) {
        calls.push("updateMany");
        const idx = rows.findIndex(
          (r) =>
            r.id === where.id &&
            r.teamId === where.teamId &&
            r.version === where.version,
        );
        if (idx === -1) return { count: 0 };
        rows[idx] = {
          ...rows[idx],
          status: String(data.status ?? rows[idx].status),
          auditChecksum: String(data.auditChecksum ?? rows[idx].auditChecksum),
          payloadJson: data.payloadJson ?? rows[idx].payloadJson,
          version: rows[idx].version + 1,
          updatedAt: new Date(),
        };
        return { count: 1 };
      },
      async deleteMany({ where }) {
        calls.push("deleteMany");
        const before = rows.length;
        const kept = rows.filter(
          (r) => !(r.id === where.id && r.teamId === where.teamId),
        );
        rows.length = 0;
        rows.push(...kept);
        return { count: before - rows.length };
      },
    },
  };

  return { client, rows, calls };
}

function makeAuthDeps(role: string | null = "ADMIN"): AuthDependencies {
  return {
    getSessionUserId: async () => (role ? "user_1" : null),
    findRestrictedToken: async () => null,
    findUserTeamMembership: async () =>
      role ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

describe("R35-F50 Redline & Version-Diff Visual Overlay", () => {
  it("verifies HMAC-SHA256 checksums and records <1.5s render SLA CloudEvent", async () => {
    const payload = { teamId: "team_a", documentId: "doc_spa_1" };
    const sig = signVersionDiffChecksum(payload, TEST_SECRET);
    assert.equal(verifyVersionDiffChecksum(payload, sig, TEST_SECRET), true);
    assert.equal(
      verifyVersionDiffChecksum(
        { ...payload, documentId: "TAMPERED" },
        sig,
        TEST_SECRET,
      ),
      false,
    );

    const { client } = makeFakePrisma();
    const service = new VersionDiffOverlayService(
      new PrismaVersionDiffOverlayRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const created = await service.createOverlay(
      {
        teamId: "team_a",
        idempotencyKey: "diff-spa-1",
        documentId: "doc_spa_1",
        fromVersion: 2,
        toVersion: 3,
        renderLatencyMs: 380,
        structuralBlockAligned: true,
        deltas: [
          {
            page: 4,
            blockId: "clause-7",
            changeType: "MODIFIED",
            summary: "Indemnity cap adjusted",
            pixelDiffRatio: 0.12,
          },
        ],
      },
      "user_1",
    );
    assert.equal(created.record.status, "READY");
    assert.equal(
      created.event.type,
      "com.signet.r35.redline_version_diff_visual_overlay.v1",
    );
    assert.equal(created.event.data.meetsRenderSla1500Ms, true);
  });

  it("enforces idempotency, 409 optimistic locking, and tenant isolation", async () => {
    const { client, calls } = makeFakePrisma();
    const service = new VersionDiffOverlayService(
      new PrismaVersionDiffOverlayRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const created = await service.createOverlay(
      {
        teamId: "team_a",
        idempotencyKey: "diff-1",
        documentId: "doc_1",
        fromVersion: 1,
        toVersion: 2,
        renderLatencyMs: 400,
        structuralBlockAligned: true,
        deltas: [
          {
            page: 1,
            blockId: "b1",
            changeType: "ADDED",
            summary: "Added term sheet appendix",
            pixelDiffRatio: 0.25,
          },
        ],
      },
      "user_1",
    );
    assert.equal(created.idempotentReplay, false);

    const replay = await service.createOverlay(
      {
        teamId: "team_a",
        idempotencyKey: "diff-1",
        documentId: "doc_1",
        fromVersion: 1,
        toVersion: 2,
        renderLatencyMs: 400,
        structuralBlockAligned: true,
        deltas: [
          {
            page: 1,
            blockId: "b1",
            changeType: "ADDED",
            summary: "Added term sheet appendix",
            pixelDiffRatio: 0.25,
          },
        ],
      },
      "user_1",
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.record.id, created.record.id);

    const other = await service.listOverlays({ teamId: "team_b", limit: 10 });
    assert.equal(other.items.length, 0);

    await assert.rejects(
      () =>
        service.updateOverlay({
          teamId: "team_a",
          id: created.record.id,
          expectedVersion: 9,
          status: "REVIEWED",
        }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 409,
    );

    const updated = await service.updateOverlay({
      teamId: "team_a",
      id: created.record.id,
      expectedVersion: 1,
      status: "REVIEWED",
    });
    assert.equal(updated.record.version, 2);
    assert.equal(updated.record.status, "REVIEWED");

    const del = await service.deleteOverlay("team_a", created.record.id);
    assert.equal(del.deleted, true);
    assert.ok(calls.includes("create"));
    assert.ok(calls.includes("updateMany"));
    assert.ok(calls.includes("deleteMany"));
  });

  it("opens per-tenant circuit breaker after 5 failures and enforces 429 rate limits", async () => {
    const repo = new PrismaVersionDiffOverlayRepository(async () => {
      throw new Error("DB unavailable");
    });
    const rlService = new VersionDiffOverlayService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 2,
    });
    await assert.rejects(() =>
      rlService.listOverlays({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(() =>
      rlService.listOverlays({ teamId: "team_rl", limit: 5 }),
    );
    await assert.rejects(
      () => rlService.listOverlays({ teamId: "team_rl", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 429,
    );

    const cbService = new VersionDiffOverlayService(repo, {
      secretOverride: TEST_SECRET,
      rateLimitCapacity: 20,
    });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() =>
        cbService.listOverlays({ teamId: "team_cb", limit: 5 }),
      );
    }
    assert.equal(cbService.isDegraded("team_cb"), true);
    await assert.rejects(
      () => cbService.listOverlays({ teamId: "team_cb", limit: 5 }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 503,
    );
  });

  it("handles REST routes (201/200/400/401/403/409) with Cache-Control: no-store", async () => {
    const { client } = makeFakePrisma();
    const service = new VersionDiffOverlayService(
      new PrismaVersionDiffOverlayRepository(async () => client),
      { secretOverride: TEST_SECRET },
    );

    const unauth = await handleGetVersionDiffOverlay(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/version-diff-overlay?teamId=team_a",
      ),
      { service, authDeps: makeAuthDeps(null) },
    );
    assert.equal(unauth.status, 401);
    assert.equal(unauth.headers.get("cache-control"), "no-store");

    const badOrder = await handlePostVersionDiffOverlay(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/version-diff-overlay",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "diff-bad",
            documentId: "doc_1",
            fromVersion: 3,
            toVersion: 2,
            deltas: [
              {
                page: 1,
                blockId: "b1",
                changeType: "MODIFIED",
                summary: "Invalid version order",
                pixelDiffRatio: 0.1,
              },
            ],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(badOrder.status, 400);

    const forbidden = await handlePostVersionDiffOverlay(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/version-diff-overlay",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "diff-r1",
            documentId: "doc_1",
            fromVersion: 1,
            toVersion: 2,
            deltas: [
              {
                page: 1,
                blockId: "b1",
                changeType: "MODIFIED",
                summary: "Clause changed",
                pixelDiffRatio: 0.1,
              },
            ],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("MEMBER") },
    );
    assert.equal(forbidden.status, 403);

    const created = await handlePostVersionDiffOverlay(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/version-diff-overlay",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            idempotencyKey: "diff-r1",
            documentId: "doc_1",
            fromVersion: 1,
            toVersion: 2,
            deltas: [
              {
                page: 1,
                blockId: "b1",
                changeType: "MODIFIED",
                summary: "Clause changed",
                pixelDiffRatio: 0.1,
              },
            ],
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(created.status, 201);
    const body = (await created.json()) as { item: { id: string } };

    const conflict = await handlePatchVersionDiffOverlay(
      new Request(
        "http://localhost/api/v2/docusend_papermaker/version-diff-overlay",
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            teamId: "team_a",
            id: body.item.id,
            expectedVersion: 5,
            status: "REVIEWED",
          }),
        },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(conflict.status, 409);

    const del = await handleDeleteVersionDiffOverlay(
      new Request(
        `http://localhost/api/v2/docusend_papermaker/version-diff-overlay?teamId=team_a&id=${body.item.id}`,
        { method: "DELETE" },
      ),
      { service, authDeps: makeAuthDeps("ADMIN") },
    );
    assert.equal(del.status, 200);
  });
});
