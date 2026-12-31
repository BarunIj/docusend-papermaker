import {
  handleCreateAnalyticsSession,
  handleDeleteAnalyticsSession,
  handleListAnalyticsSessions,
  handleRecordPageDwell,
} from "@/app/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics/handlers";
import assert from "node:assert/strict";
import test from "node:test";

import { type AuthDependencies } from "@/lib/api/v2/docusend-auth";

import { computeAnalyticsChecksum, verifyAnalyticsChecksum } from "../crypto";
import { type InvestorAnalyticsRepository } from "../repository";
import { InvestorAnalyticsService } from "../service";
import {
  type AnalyticsSessionStatus,
  InvestorAnalyticsError,
  type InvestorAnalyticsSessionRecord,
  type InvestorPageDwellEventRecord,
} from "../types";

const TEST_SECRET = "r35-f02-analytics-secret-0123456789";

class InMemoryAnalyticsRepo implements InvestorAnalyticsRepository {
  private sessions = new Map<string, InvestorAnalyticsSessionRecord>();
  private events = new Map<string, InvestorPageDwellEventRecord[]>();
  private seq = 1;

  async findByIdempotencyKey(teamId: string, idempotencyKey: string) {
    for (const s of this.sessions.values()) {
      if (s.teamId === teamId && s.idempotencyKey === idempotencyKey) return s;
    }
    return null;
  }

  async createSession(
    record: Omit<
      InvestorAnalyticsSessionRecord,
      "id" | "createdAt" | "updatedAt"
    >,
  ) {
    const now = new Date();
    const created: InvestorAnalyticsSessionRecord = {
      ...record,
      id: `sess_${this.seq++}`,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(created.id, created);
    this.events.set(created.id, []);
    return created;
  }

  async getSession(teamId: string, sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (!s || s.teamId !== teamId) return null;
    return s;
  }

  async listSessions(teamId: string, documentId?: string) {
    return Array.from(this.sessions.values()).filter(
      (s) =>
        s.teamId === teamId && (!documentId || s.documentId === documentId),
    );
  }

  async updateSessionWithVersion(params: {
    teamId: string;
    sessionId: string;
    expectedVersion: number;
    totalDwellMs: number;
    completionRate: number;
    status: AnalyticsSessionStatus;
    auditChecksum: string;
  }) {
    const existing = this.sessions.get(params.sessionId);
    if (
      !existing ||
      existing.teamId !== params.teamId ||
      existing.version !== params.expectedVersion
    ) {
      return null;
    }
    const updated: InvestorAnalyticsSessionRecord = {
      ...existing,
      totalDwellMs: params.totalDwellMs,
      completionRate: params.completionRate,
      status: params.status,
      auditChecksum: params.auditChecksum,
      version: existing.version + 1,
      updatedAt: new Date(),
    };
    this.sessions.set(updated.id, updated);
    return updated;
  }

  async appendPageEvent(
    record: Omit<InvestorPageDwellEventRecord, "id" | "recordedAt">,
  ) {
    const ev: InvestorPageDwellEventRecord = {
      ...record,
      id: `ev_${this.seq++}`,
      recordedAt: new Date(),
    };
    const list = this.events.get(record.sessionId) ?? [];
    list.push(ev);
    this.events.set(record.sessionId, list);
    return ev;
  }

  async listPageEvents(teamId: string, sessionId: string) {
    return (this.events.get(sessionId) ?? []).filter(
      (e) => e.teamId === teamId,
    );
  }

  async deleteSessionCascade(teamId: string, sessionId: string) {
    const existing = this.sessions.get(sessionId);
    if (!existing || existing.teamId !== teamId) return false;
    this.sessions.delete(sessionId);
    this.events.delete(sessionId);
    return true;
  }
}

function makeAuthDeps(
  role: "ADMIN" | "MANAGER" | "MEMBER" = "ADMIN",
  teamId = "team_a",
): Partial<AuthDependencies> {
  return {
    getSessionUserId: async () => "user_1",
    findRestrictedToken: async () => null,
    findUserTeamMembership: async (_u, t) =>
      t === teamId ? { role, status: "ACTIVE", blockedAt: null } : null,
  };
}

test("R35-F02 positive: idempotent session create, page dwell heatmap, completion rate, HMAC-SHA256 integrity", async () => {
  const repo = new InMemoryAnalyticsRepo();
  const service = new InvestorAnalyticsService(repo, TEST_SECRET);

  const first = await service.createSession({
    teamId: "team_a",
    idempotencyKey: "inv-01",
    documentId: "doc_pitch",
    linkId: "link_1",
    viewerIdentifier: "partner@sequoia.example",
    totalPages: 2,
    createdByUserId: "user_1",
  });
  assert.equal(first.idempotentReplay, false);
  assert.equal(service.verifySessionIntegrity(first.session), true);

  const replay = await service.createSession({
    teamId: "team_a",
    idempotencyKey: "inv-01",
    documentId: "doc_pitch",
    linkId: "link_1",
    viewerIdentifier: "partner@sequoia.example",
    totalPages: 2,
    createdByUserId: "user_1",
  });
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.session.id, first.session.id);

  const p1 = await service.recordPageDwell({
    teamId: "team_a",
    sessionId: first.session.id,
    expectedVersion: 1,
    pageNumber: 1,
    enteredAtMs: 1000,
    exitedAtMs: 5500,
  });
  assert.equal(p1.session.completionRate, 0.5);
  assert.equal(p1.session.totalDwellMs, 4500);

  const p2 = await service.recordPageDwell({
    teamId: "team_a",
    sessionId: first.session.id,
    expectedVersion: 2,
    pageNumber: 2,
    enteredAtMs: 6000,
    exitedAtMs: 9000,
  });
  assert.equal(p2.session.completionRate, 1);
  assert.equal(p2.session.status, "COMPLETED");

  const heatmap = await service.getPageHeatmap("team_a", first.session.id);
  assert.deepEqual(heatmap, [
    { pageNumber: 1, totalDwellMs: 4500, visitCount: 1 },
    { pageNumber: 2, totalDwellMs: 3000, visitCount: 1 },
  ]);
});

test("R35-F02 negative: tampered checksum rejected", () => {
  const sig = computeAnalyticsChecksum({ dwell: 100 }, TEST_SECRET);
  assert.equal(verifyAnalyticsChecksum({ dwell: 100 }, sig, TEST_SECRET), true);
  assert.equal(
    verifyAnalyticsChecksum({ dwell: 999 }, sig, TEST_SECRET),
    false,
  );
});

test("R35-F02 negative: optimistic locking throws 409 VERSION_CONFLICT", async () => {
  const repo = new InMemoryAnalyticsRepo();
  const service = new InvestorAnalyticsService(repo, TEST_SECRET);
  const { session } = await service.createSession({
    teamId: "team_a",
    idempotencyKey: "inv-lock",
    documentId: "doc_1",
    linkId: "link_1",
    viewerIdentifier: "lp@fund.example",
    totalPages: 5,
    createdByUserId: "user_1",
  });

  await service.recordPageDwell({
    teamId: "team_a",
    sessionId: session.id,
    expectedVersion: 1,
    pageNumber: 1,
    enteredAtMs: 100,
    exitedAtMs: 500,
  });

  await assert.rejects(
    () =>
      service.recordPageDwell({
        teamId: "team_a",
        sessionId: session.id,
        expectedVersion: 1,
        pageNumber: 2,
        enteredAtMs: 600,
        exitedAtMs: 900,
      }),
    (err: unknown) =>
      err instanceof InvestorAnalyticsError &&
      err.httpStatus === 409 &&
      err.code === "VERSION_CONFLICT",
  );
});

test("R35-F02 negative: per-tenant degraded mode isolation & cascade delete non-resurrection", async () => {
  const repo = new InMemoryAnalyticsRepo();
  const service = new InvestorAnalyticsService(repo, TEST_SECRET);
  service.setTenantDegradedMode("team_a", true);

  const a = await service.createSession({
    teamId: "team_a",
    idempotencyKey: "deg-a",
    documentId: "doc_1",
    linkId: "link_1",
    viewerIdentifier: "a@vc.example",
    totalPages: 3,
    createdByUserId: "u1",
  });
  const b = await service.createSession({
    teamId: "team_b",
    idempotencyKey: "deg-b",
    documentId: "doc_2",
    linkId: "link_2",
    viewerIdentifier: "b@vc.example",
    totalPages: 3,
    createdByUserId: "u2",
  });
  assert.equal(a.session.status, "DEGRADED_FALLBACK");
  assert.equal(b.session.status, "ACTIVE");

  await service.recordPageDwell({
    teamId: "team_b",
    sessionId: b.session.id,
    expectedVersion: 1,
    pageNumber: 1,
    enteredAtMs: 100,
    exitedAtMs: 200,
  });
  await service.deleteSession("team_b", b.session.id);
  assert.deepEqual(await repo.listPageEvents("team_b", b.session.id), []);
  await assert.rejects(
    () => service.getSession("team_b", b.session.id),
    (err: unknown) =>
      err instanceof InvestorAnalyticsError && err.httpStatus === 404,
  );
});

test("R35-F02 API positive & negative: 401, 403 spoofed header, 403 MEMBER write, 201/200 ADMIN flow", async () => {
  const repo = new InMemoryAnalyticsRepo();
  const service = new InvestorAnalyticsService(repo, TEST_SECRET);
  const baseUrl =
    "https://app.docusend.local/api/v2/docusend_papermaker/tracked-page-by-page-investor-analytics";

  const unauth = await handleListAnalyticsSessions(
    new Request(`${baseUrl}?teamId=team_a`),
    {
      service,
      authDeps: {
        getSessionUserId: async () => null,
        findRestrictedToken: async () => null,
      },
    },
  );
  assert.equal(unauth.status, 401);

  const spoofed = await handleListAnalyticsSessions(
    new Request(`${baseUrl}?teamId=team_a`, {
      headers: { "x-tenant-id": "team_b" },
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(spoofed.status, 403);

  const memberWrite = await handleCreateAnalyticsSession(
    new Request(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "m1",
      },
      body: JSON.stringify({
        teamId: "team_a",
        documentId: "d1",
        linkId: "l1",
        viewerIdentifier: "v@vc.example",
        totalPages: 4,
      }),
    }),
    { service, authDeps: makeAuthDeps("MEMBER", "team_a") },
  );
  assert.equal(memberWrite.status, 403);

  const created = await handleCreateAnalyticsSession(
    new Request(baseUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "adm-1",
      },
      body: JSON.stringify({
        teamId: "team_a",
        documentId: "d1",
        linkId: "l1",
        viewerIdentifier: "v@vc.example",
        totalPages: 4,
      }),
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(created.status, 201);
  const { session } = (await created.json()) as { session: { id: string } };

  const patched = await handleRecordPageDwell(
    new Request(baseUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        teamId: "team_a",
        sessionId: session.id,
        expectedVersion: 1,
        pageNumber: 1,
        enteredAtMs: 1000,
        exitedAtMs: 3500,
      }),
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(patched.status, 200);

  const deleted = await handleDeleteAnalyticsSession(
    new Request(`${baseUrl}?teamId=team_a&sessionId=${session.id}`, {
      method: "DELETE",
    }),
    { service, authDeps: makeAuthDeps("ADMIN", "team_a") },
  );
  assert.equal(deleted.status, 200);
});
