import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { EnvConfigError } from "../../api/v2/docusend-env";
import {
  decryptForensicPayload,
  encryptForensicPayload,
  hashViewerIdentity,
  signForensicWatermark,
  verifyForensicWatermark,
} from "../crypto";
import { InMemoryDynamicWatermarkRepository } from "../repository";
import { DynamicWatermarkService } from "../service";
import { WatermarkError } from "../types";
import {
  type AllowedTeamRole,
  type DynamicWatermarkHandlerDeps,
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
  type RequireTeamAuthFn,
} from "../../../app/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence/handlers";

const TEST_SECRET = "test-forensic-watermark-secret-32-bytes-minimum";

interface SimulatedSession {
  userId: string;
  memberships: Record<string, AllowedTeamRole>;
}

function createStrictTestAuth(
  sessions: Record<string, SimulatedSession>,
): RequireTeamAuthFn {
  return async ({ request, teamId, allowedRoles }) => {
    const authHeader = request.headers.get("authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        error: "Authentication required",
      };
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const session = sessions[token];
    if (!session) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        error: "Invalid session token",
      };
    }

    const membershipRole = session.memberships[teamId];
    if (!membershipRole || !allowedRoles.includes(membershipRole)) {
      return {
        ok: false,
        status: 403,
        code: "FORBIDDEN",
        error: "Insufficient team permissions",
      };
    }

    return {
      ok: true,
      userId: session.userId,
      teamId,
      role: membershipRole,
    };
  };
}

describe("Feature R35-F04: Dynamic Watermarks & Screenshot Fence", () => {
  const SECRET_ENV_KEYS = [
    "DOCUSEND_WATERMARK_SECRET",
    "DOCUSEND_SIGNING_SECRET",
    "NEXTAUTH_SECRET",
  ] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const key of SECRET_ENV_KEYS) {
      savedEnv[key] = process.env[key];
    }
    process.env.DOCUSEND_WATERMARK_SECRET = TEST_SECRET;
  });

  afterEach(() => {
    for (const key of SECRET_ENV_KEYS) {
      const value = savedEnv[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("1. creates policy with Idempotency-Key deduplication without creating duplicates", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const first = await service.createPolicy({
      teamId: "team_alpha",
      idempotencyKey: "idem-policy-001",
      documentId: "doc_pitch_deck",
      templateText: "CONFIDENTIAL | {{viewer_hash}} | {{document_id}}",
      opacity: 0.3,
      rotationDeg: -30,
      createdByUserId: "user_admin_1",
    });

    const replay = await service.createPolicy({
      teamId: "team_alpha",
      idempotencyKey: "idem-policy-001",
      documentId: "doc_pitch_deck",
      templateText: "DIFFERENT TEMPLATE SHOULD NOT OVERWRITE",
      opacity: 0.8,
      rotationDeg: 15,
      createdByUserId: "user_admin_1",
    });

    assert.equal(first.idempotentReplay, false);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.policy.id, first.policy.id);
    assert.equal(replay.policy.templateText, first.policy.templateText);
    assert.equal(replay.policy.version, 1);

    const listed = await service.listPolicies("team_alpha");
    assert.equal(listed.length, 1);
  });

  it("2. renders AES-256-GCM encrypted + HMAC-SHA256 signed forensic watermark and verifies round-trip", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const { policy } = await service.createPolicy({
      teamId: "team_alpha",
      idempotencyKey: "idem-render-001",
      documentId: "doc_term_sheet",
      templateText: "DO NOT SHARE | {{viewer_hash}} | {{timestamp}}",
      createdByUserId: "user_admin_1",
    });

    const rawEmail = "Investor.Alice@Example.com";
    const rendered = await service.renderForensicWatermark({
      teamId: "team_alpha",
      policyId: policy.id,
      viewerIdentity: rawEmail,
      signals: {
        screenCaptureApiDetected: true,
        focusLostCount: 2,
      },
    });

    assert.equal(rendered.degradedFallbackUsed, false);
    assert.equal(
      rendered.viewerHash,
      hashViewerIdentity(rawEmail, "team_alpha"),
    );
    assert.ok(!rendered.renderedText.includes(rawEmail));
    assert.ok(!rendered.encryptedForensicPayload.includes(rawEmail));
    assert.ok(rendered.fenceRiskScore >= 0.75 && rendered.fenceRiskScore <= 1);
    assert.equal(rendered.fenceAction, "HARD_FENCE");
    assert.ok(rendered.evaluationLatencyMs >= 0);

    const verified = service.verifyRenderedWatermark({
      teamId: "team_alpha",
      policyId: policy.id,
      viewerHash: rendered.viewerHash,
      encryptedForensicPayload: rendered.encryptedForensicPayload,
      forensicSignature: rendered.forensicSignature,
    });

    assert.equal(verified.valid, true);
    assert.equal(verified.payload.documentId, "doc_term_sheet");
    assert.equal(verified.payload.viewerHash, rendered.viewerHash);
    assert.equal(verified.payload.mode, "DYNAMIC");

    const audits = await service.listRenderAudits("team_alpha", policy.id);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].viewerHash, rendered.viewerHash);
  });

  it("3. rejects tampered AES-256-GCM ciphertext and tampered HMAC-SHA256 signatures", async () => {
    const encrypted = encryptForensicPayload(
      JSON.stringify({ secret: "forensic-marker" }),
      TEST_SECRET,
    );
    const decrypted = decryptForensicPayload(encrypted, TEST_SECRET);
    assert.equal(JSON.parse(decrypted).secret, "forensic-marker");

    const parts = encrypted.split(":");
    const tamperedCiphertext = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3].slice(0, -2)}AA`;
    assert.throws(
      () => decryptForensicPayload(tamperedCiphertext, TEST_SECRET),
      (err: unknown) =>
        err instanceof WatermarkError &&
        err.code === "TAMPERED_PAYLOAD" &&
        err.httpStatus === 400,
    );

    const sig = signForensicWatermark("payload-body", TEST_SECRET);
    assert.equal(
      verifyForensicWatermark("payload-body", sig, TEST_SECRET),
      true,
    );
    const tamperedSig = `${sig.slice(0, -2)}${sig.endsWith("00") ? "ff" : "00"}`;
    assert.equal(
      verifyForensicWatermark("payload-body", tamperedSig, TEST_SECRET),
      false,
    );

    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const { policy } = await service.createPolicy({
      teamId: "team_alpha",
      idempotencyKey: "idem-tamper-001",
      documentId: "doc_tamper",
      templateText: "CONFIDENTIAL {{viewer_hash}}",
      createdByUserId: "user_admin_1",
    });
    const rendered = await service.renderForensicWatermark({
      teamId: "team_alpha",
      policyId: policy.id,
      viewerIdentity: "viewer@example.com",
    });

    assert.throws(
      () =>
        service.verifyRenderedWatermark({
          teamId: "team_alpha",
          policyId: policy.id,
          viewerHash: rendered.viewerHash,
          encryptedForensicPayload: rendered.encryptedForensicPayload,
          forensicSignature: tamperedSig,
        }),
      (err: unknown) =>
        err instanceof WatermarkError &&
        err.code === "INVALID_SIGNATURE" &&
        err.httpStatus === 400,
    );
  });

  it("4. enforces optimistic locking and returns 409 VERSION_CONFLICT on stale version", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const { policy } = await service.createPolicy({
      teamId: "team_alpha",
      idempotencyKey: "idem-lock-001",
      documentId: "doc_lock",
      templateText: "V1 {{viewer_hash}}",
      createdByUserId: "user_admin_1",
    });

    const updated = await service.updatePolicy({
      teamId: "team_alpha",
      policyId: policy.id,
      expectedVersion: 1,
      templateText: "V2 {{viewer_hash}}",
      opacity: 0.4,
    });
    assert.equal(updated.version, 2);

    await assert.rejects(
      () =>
        service.updatePolicy({
          teamId: "team_alpha",
          policyId: policy.id,
          expectedVersion: 1,
          templateText: "STALE WRITE",
        }),
      (err: unknown) =>
        err instanceof WatermarkError &&
        err.code === "VERSION_CONFLICT" &&
        err.httpStatus === 409,
    );
  });

  it("5. isolates degraded mode per tenant and emits OWN03_PROVIDER_UNAVAILABLE static fallback", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const { policy: policyA } = await service.createPolicy({
      teamId: "team_degraded",
      idempotencyKey: "idem-deg-a",
      documentId: "doc_a",
      templateText: "DYNAMIC A {{viewer_hash}}",
      createdByUserId: "user_a",
    });
    const { policy: policyB } = await service.createPolicy({
      teamId: "team_healthy",
      idempotencyKey: "idem-deg-b",
      documentId: "doc_b",
      templateText: "DYNAMIC B {{viewer_hash}}",
      createdByUserId: "user_b",
    });

    service.setTenantDegradedMode("team_degraded", true);

    const renderedA = await service.renderForensicWatermark({
      teamId: "team_degraded",
      policyId: policyA.id,
      viewerIdentity: "alice@tenant-a.test",
      correlationId: "corr_degraded_test_1",
    });
    const renderedB = await service.renderForensicWatermark({
      teamId: "team_healthy",
      policyId: policyB.id,
      viewerIdentity: "bob@tenant-b.test",
    });

    assert.equal(renderedA.degradedFallbackUsed, true);
    assert.deepEqual(renderedA.degradedMetadata, {
      code: "OWN03_PROVIDER_UNAVAILABLE",
      retryable: true,
      degraded_fallback_used: true,
      correlation_id: "corr_degraded_test_1",
    });
    assert.ok(renderedA.renderedText.startsWith("CONFIDENTIAL | DOC:doc_a"));

    assert.equal(renderedB.degradedFallbackUsed, false);
    assert.equal(renderedB.degradedMetadata, undefined);
    assert.ok(renderedB.renderedText.startsWith("DYNAMIC B "));
  });

  it("6. enforces strict cross-tenant isolation across read, update, render, verify, and delete", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const { policy } = await service.createPolicy({
      teamId: "team_one",
      idempotencyKey: "idem-iso-1",
      documentId: "doc_secret",
      templateText: "TEAM ONE {{viewer_hash}}",
      createdByUserId: "user_1",
    });
    const rendered = await service.renderForensicWatermark({
      teamId: "team_one",
      policyId: policy.id,
      viewerIdentity: "member@team-one.test",
    });

    await assert.rejects(
      () => service.getPolicy("team_two", policy.id),
      (err: unknown) => err instanceof WatermarkError && err.httpStatus === 404,
    );
    await assert.rejects(
      () =>
        service.updatePolicy({
          teamId: "team_two",
          policyId: policy.id,
          expectedVersion: 1,
          templateText: "HIJACKED",
        }),
      (err: unknown) => err instanceof WatermarkError && err.httpStatus === 404,
    );
    await assert.rejects(
      () =>
        service.renderForensicWatermark({
          teamId: "team_two",
          policyId: policy.id,
          viewerIdentity: "intruder@team-two.test",
        }),
      (err: unknown) => err instanceof WatermarkError && err.httpStatus === 404,
    );
    assert.throws(
      () =>
        service.verifyRenderedWatermark({
          teamId: "team_two",
          policyId: policy.id,
          viewerHash: rendered.viewerHash,
          encryptedForensicPayload: rendered.encryptedForensicPayload,
          forensicSignature: rendered.forensicSignature,
        }),
      (err: unknown) =>
        err instanceof WatermarkError && err.code === "INVALID_SIGNATURE",
    );
    await assert.rejects(
      () => service.deletePolicy("team_two", policy.id),
      (err: unknown) => err instanceof WatermarkError && err.httpStatus === 404,
    );
  });

  it("7. cascade deletes policy and render audits without resurrection", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });

    const { policy } = await service.createPolicy({
      teamId: "team_alpha",
      idempotencyKey: "idem-del-001",
      documentId: "doc_ephemeral",
      templateText: "EPHEMERAL {{viewer_hash}}",
      createdByUserId: "user_admin_1",
    });

    await service.renderForensicWatermark({
      teamId: "team_alpha",
      policyId: policy.id,
      viewerIdentity: "viewer1@example.com",
    });
    await service.renderForensicWatermark({
      teamId: "team_alpha",
      policyId: policy.id,
      viewerIdentity: "viewer2@example.com",
    });

    const deleted = await service.deletePolicy("team_alpha", policy.id);
    assert.equal(deleted.deleted, true);
    assert.equal(deleted.deletedAuditCount, 2);

    await assert.rejects(
      () => service.getPolicy("team_alpha", policy.id),
      (err: unknown) => err instanceof WatermarkError && err.httpStatus === 404,
    );
    const remainingPolicies = await service.listPolicies("team_alpha");
    assert.equal(remainingPolicies.length, 0);
    const remainingAudits = await repo.listRenderAudits(
      "team_alpha",
      policy.id,
    );
    assert.equal(remainingAudits.length, 0);
  });

  it("8. supports authorized API POST (201), GET (200), PATCH (200/409), DELETE (200) with Cache-Control: no-store", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const deps: DynamicWatermarkHandlerDeps = {
      service,
      requireTeamAuthOverride: createStrictTestAuth({
        "tok-admin": {
          userId: "user_admin",
          memberships: { team_alpha: "ADMIN" },
        },
        "tok-member": {
          userId: "user_member",
          memberships: { team_alpha: "MEMBER" },
        },
      }),
    };

    const createReq = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok-admin",
          "Idempotency-Key": "api-idem-1",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          documentId: "doc_api_1",
          templateText: "API WATERMARK {{viewer_hash}}",
        }),
      },
    );
    const createRes = await handlePost(createReq, deps);
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get("cache-control"), "no-store");
    const createdBody = (await createRes.json()) as {
      policy: { id: string; version: number };
    };
    assert.equal(createdBody.policy.version, 1);

    const getReq = new Request(
      `https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence?teamId=team_alpha&policyId=${createdBody.policy.id}`,
      {
        method: "GET",
        headers: {
          Authorization: "Bearer tok-member",
        },
      },
    );
    const getRes = await handleGet(getReq, deps);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const patchReq = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok-admin",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          policyId: createdBody.policy.id,
          expectedVersion: 1,
          opacity: 0.45,
        }),
      },
    );
    const patchRes = await handlePatch(patchReq, deps);
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.headers.get("cache-control"), "no-store");

    const stalePatchReq = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok-admin",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          policyId: createdBody.policy.id,
          expectedVersion: 1,
          opacity: 0.6,
        }),
      },
    );
    const stalePatchRes = await handlePatch(stalePatchReq, deps);
    assert.equal(stalePatchRes.status, 409);
    assert.equal(stalePatchRes.headers.get("cache-control"), "no-store");

    const deleteReq = new Request(
      `https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence?teamId=team_alpha&policyId=${createdBody.policy.id}`,
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer tok-admin",
        },
      },
    );
    const deleteRes = await handleDelete(deleteReq, deps);
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.headers.get("cache-control"), "no-store");
  });

  it("9. returns 401 when unauthenticated", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const deps: DynamicWatermarkHandlerDeps = {
      service,
      requireTeamAuthOverride: createStrictTestAuth({}),
    };

    const req = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence?teamId=team_alpha",
      { method: "GET" },
    );
    const res = await handleGet(req, deps);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("10. returns 403 on spoofed headers and MEMBER write downgrade", async () => {
    const repo = new InMemoryDynamicWatermarkRepository();
    const service = new DynamicWatermarkService({
      repository: repo,
      signingSecret: TEST_SECRET,
    });
    const deps: DynamicWatermarkHandlerDeps = {
      service,
      requireTeamAuthOverride: createStrictTestAuth({
        "tok-member": {
          userId: "user_member",
          memberships: { team_alpha: "MEMBER" },
        },
        "tok-manager": {
          userId: "user_manager",
          memberships: { team_alpha: "MANAGER" },
        },
      }),
    };

    const spoofedPost = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok-member",
          "Idempotency-Key": "spoof-1",
          "x-tenant-id": "team_alpha",
          "x-actor-roles": "ADMIN",
          "x-actor-permissions": "ALL",
          "x-actor-id": "spoofed_admin",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          documentId: "doc_spoof",
          templateText: "SPOOFED",
        }),
      },
    );
    const postRes = await handlePost(spoofedPost, deps);
    assert.equal(postRes.status, 403);
    assert.equal(postRes.headers.get("cache-control"), "no-store");

    const memberPatch = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok-member",
          "x-actor-roles": "ADMIN",
        },
        body: JSON.stringify({
          teamId: "team_alpha",
          policyId: "dwm_any",
          expectedVersion: 1,
          opacity: 0.5,
        }),
      },
    );
    const patchRes = await handlePatch(memberPatch, deps);
    assert.equal(patchRes.status, 403);

    const managerDelete = new Request(
      "https://app.docusend.test/api/v2/docusend_papermaker/dynamic-watermarks-screenshot-fence?teamId=team_alpha&policyId=dwm_any",
      {
        method: "DELETE",
        headers: {
          Authorization: "Bearer tok-manager",
          "x-actor-roles": "ADMIN",
        },
      },
    );
    const deleteRes = await handleDelete(managerDelete, deps);
    assert.equal(deleteRes.status, 403);
  });

  it("11. fails closed with EnvConfigError when no explicit signingSecret or env secret is configured", () => {
    delete process.env.DOCUSEND_WATERMARK_SECRET;
    delete process.env.DOCUSEND_SIGNING_SECRET;
    delete process.env.NEXTAUTH_SECRET;

    const repo = new InMemoryDynamicWatermarkRepository();
    assert.throws(
      () => new DynamicWatermarkService({ repository: repo }),
      (err: unknown) =>
        err instanceof EnvConfigError &&
        err.code === "ENV_CONFIG_ERROR" &&
        err.httpStatus === 500,
    );
  });
});
