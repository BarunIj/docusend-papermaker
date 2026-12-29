import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  handleDelete,
  handleGet,
  handlePatch,
  handlePost,
  type AllowedTeamRole,
  type AuthInvocationInput,
} from "../../../app/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate/handlers.ts";
import {
  InMemoryNdaClickwrapRepository,
  NdaClickwrapError,
  NdaClickwrapService,
  validateRuleDag,
  type NdaRuleDag,
} from "../index.ts";

const VALID_DAG: NdaRuleDag = {
  nodes: [
    {
      id: "scroll_check",
      condition: "viewer.scrolledToBottom == true",
      dependsOn: [],
      action: "REQUIRE_SCROLL",
    },
    {
      id: "clickwrap_sign",
      condition: "viewer.acceptedTerms == true",
      dependsOn: ["scroll_check"],
      action: "REQUIRE_SIGNATURE",
    },
    {
      id: "unlock_doc",
      condition: "receipt.verified == true",
      dependsOn: ["clickwrap_sign"],
      action: "ALLOW",
    },
  ],
};

function buildStrictMockAuth(
  session: { userId: string; role: AllowedTeamRole; teamId: string } | null,
) {
  return async (input: AuthInvocationInput) => {
    const authHeader = input.request.headers.get("authorization");
    if (!session || authHeader !== `Bearer valid-${session.userId}`) {
      return { ok: false, status: 401, error: "Authentication required" };
    }
    if (session.teamId !== input.teamId) {
      return { ok: false, status: 403, error: "Cross-tenant access denied" };
    }
    if (!input.allowedRoles.includes(session.role)) {
      return {
        ok: false,
        status: 403,
        error: `Role ${session.role} is not permitted`,
      };
    }
    return {
      ok: true,
      userId: session.userId,
      role: session.role,
      teamId: session.teamId,
    };
  };
}

describe("Feature R35-F05: Inline R33 NDA Clickwrap Gate", () => {
  it("1. creates an NDA policy with valid DAG and deduplicates by idempotencyKey", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, {
      hmacSecret: "test-secret",
    });

    const first = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-nda-001",
      documentId: "doc-100",
      ndaTitle: "Series A Mutual NDA",
      ndaBody: "Confidential terms v1",
      ruleDag: VALID_DAG,
      requireFullScroll: true,
      createdByUserId: "user-admin-1",
    });

    assert.equal(first.idempotentHit, false);
    assert.equal(first.policy.version, 1);
    assert.equal(first.policy.status, "ACTIVE");
    assert.deepEqual(first.topologicalOrder, [
      "scroll_check",
      "clickwrap_sign",
      "unlock_doc",
    ]);

    const second = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-nda-001",
      documentId: "doc-100",
      ndaTitle: "Series A Mutual NDA",
      ndaBody: "Confidential terms v1",
      ruleDag: VALID_DAG,
      requireFullScroll: true,
      createdByUserId: "user-admin-1",
    });

    assert.equal(second.idempotentHit, true);
    assert.equal(second.policy.id, first.policy.id);
    const listed = await service.listPolicies("team-alpha");
    assert.equal(listed.length, 1);
  });

  it("2. records hash-chained acceptance receipts and verifies full chain and HMAC integrity", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, {
      hmacSecret: "chain-key-1",
    });

    const { policy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-chain-1",
      documentId: "doc-200",
      ndaTitle: "Investor Data Room NDA",
      ndaBody: "Strict confidentiality body",
      ruleDag: VALID_DAG,
      requireFullScroll: true,
      createdByUserId: "user-admin-1",
    });

    const r1 = await service.recordAcceptance({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "alice@example.com",
      scrolledToBottom: true,
    });
    const r2 = await service.recordAcceptance({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "bob@example.com",
      scrolledToBottom: true,
    });

    assert.equal(r2.previousChainHash, r1.entryChainHash);
    const verification = await service.verifyAuditChain(
      "team-alpha",
      policy.id,
    );
    assert.equal(verification.valid, true);
    assert.equal(verification.totalReceipts, 2);
    assert.equal(verification.headChainHash, r2.entryChainHash);
  });

  it("3. unlocks fail-closed gate only after verified acceptance matching current ndaBodySha256", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "gate-key-1" });

    const { policy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-gate-1",
      documentId: "doc-300",
      ndaTitle: "Board Pack NDA",
      ndaBody: "NDA version 1 text",
      ruleDag: VALID_DAG,
      requireFullScroll: true,
      createdByUserId: "user-admin-1",
    });

    const beforeAccept = await service.evaluateGateAccess({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "carol@example.com",
    });
    assert.equal(beforeAccept.allowed, false);
    assert.equal(beforeAccept.reason, "ACCEPTANCE_REQUIRED");

    const receipt = await service.recordAcceptance({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "carol@example.com",
      scrolledToBottom: true,
    });

    const afterAccept = await service.evaluateGateAccess({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "carol@example.com",
    });
    assert.equal(afterAccept.allowed, true);
    assert.equal(afterAccept.reason, "VERIFIED_ACCEPTANCE");
    assert.equal(afterAccept.receiptId, receipt.id);

    await service.updatePolicy({
      teamId: "team-alpha",
      policyId: policy.id,
      expectedVersion: 1,
      ndaBody: "NDA version 2 updated text",
    });

    const afterBodyChange = await service.evaluateGateAccess({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "carol@example.com",
    });
    assert.equal(afterBodyChange.allowed, false);
    assert.equal(afterBodyChange.reason, "ACCEPTANCE_REQUIRED");
  });

  it("4. executes authorized API POST/GET/PATCH/DELETE flow with Cache-Control: no-store", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "api-secret" });
    const adminAuth = buildStrictMockAuth({
      userId: "admin-1",
      role: "ADMIN",
      teamId: "team-alpha",
    });

    const postReq = new Request(
      "https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-admin-1",
        },
        body: JSON.stringify({
          teamId: "team-alpha",
          idempotencyKey: "api-idem-1",
          documentId: "doc-api-1",
          ndaTitle: "API Test NDA",
          ndaBody: "Confidential API NDA text",
          ruleDag: VALID_DAG,
        }),
      },
    );

    const postRes = await handlePost(postReq, { service, authFn: adminAuth });
    assert.equal(postRes.status, 201);
    assert.equal(postRes.headers.get("cache-control"), "no-store");
    const postJson = (await postRes.json()) as {
      policy: { id: string; version: number };
    };

    const getReq = new Request(
      `https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate?teamId=team-alpha&policyId=${postJson.policy.id}`,
      {
        method: "GET",
        headers: { Authorization: "Bearer valid-admin-1" },
      },
    );
    const getRes = await handleGet(getReq, { service, authFn: adminAuth });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.headers.get("cache-control"), "no-store");

    const patchReq = new Request(
      "https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate",
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-admin-1",
        },
        body: JSON.stringify({
          teamId: "team-alpha",
          policyId: postJson.policy.id,
          expectedVersion: 1,
          ndaTitle: "API Test NDA Updated",
        }),
      },
    );
    const patchRes = await handlePatch(patchReq, {
      service,
      authFn: adminAuth,
    });
    assert.equal(patchRes.status, 200);
    const patchJson = (await patchRes.json()) as {
      policy: { version: number };
    };
    assert.equal(patchJson.policy.version, 2);

    const delReq = new Request(
      `https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate?teamId=team-alpha&policyId=${postJson.policy.id}&expectedVersion=2`,
      {
        method: "DELETE",
        headers: { Authorization: "Bearer valid-admin-1" },
      },
    );
    const delRes = await handleDelete(delReq, { service, authFn: adminAuth });
    assert.equal(delRes.status, 200);
    assert.equal(delRes.headers.get("cache-control"), "no-store");
  });

  it("5. rejects cyclic rule DAGs with 400 CYCLIC_RULE_DAG", async () => {
    const cyclicDag: NdaRuleDag = {
      nodes: [
        { id: "n1", condition: "a", dependsOn: ["n3"] },
        { id: "n2", condition: "b", dependsOn: ["n1"] },
        { id: "n3", condition: "c", dependsOn: ["n2"] },
      ],
    };

    assert.throws(
      () => validateRuleDag(cyclicDag),
      (err: unknown) =>
        err instanceof NdaClickwrapError &&
        err.httpStatus === 400 &&
        err.code === "CYCLIC_RULE_DAG",
    );

    const selfCycleDag: NdaRuleDag = {
      nodes: [{ id: "self", condition: "x", dependsOn: ["self"] }],
    };

    assert.throws(
      () => validateRuleDag(selfCycleDag),
      (err: unknown) =>
        err instanceof NdaClickwrapError &&
        err.httpStatus === 400 &&
        err.code === "CYCLIC_RULE_DAG",
    );
  });

  it("6. detects tampered audit chain entry and fails closed on gate evaluation", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "tamper-key" });

    const { policy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-tamper-1",
      documentId: "doc-400",
      ndaTitle: "Tamper Test NDA",
      ndaBody: "Immutable audit body",
      ruleDag: VALID_DAG,
      createdByUserId: "user-admin-1",
    });

    const receipt = await service.recordAcceptance({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "dave@example.com",
      scrolledToBottom: true,
    });

    repo.tamperReceiptForTest(receipt.id, (r) => {
      r.signerEmailHash = "f".repeat(64);
    });

    const verification = await service.verifyAuditChain(
      "team-alpha",
      policy.id,
    );
    assert.equal(verification.valid, false);
    assert.equal(verification.brokenAtIndex, 0);
    assert.equal(verification.brokenReceiptId, receipt.id);

    const gate = await service.evaluateGateAccess({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "dave@example.com",
    });
    assert.equal(gate.allowed, false);
    assert.equal(gate.reason, "AUDIT_CHAIN_TAMPERED");
    assert.equal(gate.chainValid, false);
  });

  it("7. fails closed for unaccepted signers and blocks acceptance without full scroll", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "scroll-key" });

    const { policy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-scroll-1",
      documentId: "doc-500",
      ndaTitle: "Scroll Required NDA",
      ndaBody: "Must scroll to bottom",
      ruleDag: VALID_DAG,
      requireFullScroll: true,
      createdByUserId: "user-admin-1",
    });

    await assert.rejects(
      () =>
        service.recordAcceptance({
          teamId: "team-alpha",
          policyId: policy.id,
          signerEmail: "eve@example.com",
          scrolledToBottom: false,
        }),
      (err: unknown) =>
        err instanceof NdaClickwrapError &&
        err.httpStatus === 400 &&
        err.code === "INVALID_INPUT",
    );

    const gate = await service.evaluateGateAccess({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "eve@example.com",
    });
    assert.equal(gate.allowed, false);
    assert.equal(gate.reason, "ACCEPTANCE_REQUIRED");
  });

  it("8. preserves immutable acceptance receipt count when revoking/deleting a policy", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "revoke-key" });

    const { policy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-revoke-1",
      documentId: "doc-600",
      ndaTitle: "Audit Preserved NDA",
      ndaBody: "Legal record cannot be decremented",
      ruleDag: VALID_DAG,
      createdByUserId: "user-admin-1",
    });

    await service.recordAcceptance({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "signer1@example.com",
      scrolledToBottom: true,
    });
    await service.recordAcceptance({
      teamId: "team-alpha",
      policyId: policy.id,
      signerEmail: "signer2@example.com",
      scrolledToBottom: true,
    });

    const beforeCount = await service.countReceipts("team-alpha", policy.id);
    assert.equal(beforeCount, 2);

    const revokeResult = await service.revokePolicy("team-alpha", policy.id, 1);
    assert.equal(revokeResult.policy.status, "REVOKED");
    assert.equal(revokeResult.preservedReceiptCount, 2);

    const afterCount = await service.countReceipts("team-alpha", policy.id);
    assert.equal(afterCount, 2);

    const chain = await service.verifyAuditChain("team-alpha", policy.id);
    assert.equal(chain.valid, true);
    assert.equal(chain.totalReceipts, 2);
  });

  it("9. enforces optimistic locking and returns 409 VERSION_CONFLICT on stale version", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "lock-key" });

    const { policy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-lock-1",
      documentId: "doc-700",
      ndaTitle: "Versioned NDA",
      ndaBody: "Body v1",
      ruleDag: VALID_DAG,
      createdByUserId: "user-admin-1",
    });

    await service.updatePolicy({
      teamId: "team-alpha",
      policyId: policy.id,
      expectedVersion: 1,
      ndaTitle: "Versioned NDA v2",
    });

    await assert.rejects(
      () =>
        service.updatePolicy({
          teamId: "team-alpha",
          policyId: policy.id,
          expectedVersion: 1,
          ndaTitle: "Stale Write",
        }),
      (err: unknown) =>
        err instanceof NdaClickwrapError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );
  });

  it("10. isolates per-tenant degraded mode and enforces strict tenant boundaries", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "iso-key" });

    const { policy: alphaPolicy } = await service.createPolicy({
      teamId: "team-alpha",
      idempotencyKey: "idem-iso-1",
      documentId: "doc-800",
      ndaTitle: "Alpha NDA",
      ndaBody: "Alpha body",
      ruleDag: VALID_DAG,
      createdByUserId: "admin-alpha",
    });

    service.markTenantDegraded("team-alpha");
    assert.equal(service.isTenantDegraded("team-alpha"), true);
    assert.equal(service.isTenantDegraded("team-beta"), false);

    const alphaGate = await service.evaluateGateAccess({
      teamId: "team-alpha",
      policyId: alphaPolicy.id,
      signerEmail: "someone@example.com",
    });
    assert.equal(alphaGate.allowed, false);
    assert.equal(alphaGate.reason, "TENANT_DEGRADED");

    const betaCreated = await service.createPolicy({
      teamId: "team-beta",
      idempotencyKey: "idem-iso-1",
      documentId: "doc-800",
      ndaTitle: "Beta NDA",
      ndaBody: "Beta body",
      ruleDag: VALID_DAG,
      createdByUserId: "admin-beta",
    });
    assert.equal(betaCreated.policy.teamId, "team-beta");

    await assert.rejects(
      () => service.getPolicy("team-beta", alphaPolicy.id),
      (err: unknown) =>
        err instanceof NdaClickwrapError &&
        err.httpStatus === 404 &&
        err.code === "NOT_FOUND",
    );
  });

  it("11. returns 401 when unauthenticated even if spoofed headers are supplied", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "auth-key" });
    const unauth = buildStrictMockAuth(null);

    const req = new Request(
      "https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate?teamId=team-alpha",
      {
        method: "GET",
        headers: {
          "x-tenant-id": "team-alpha",
          "x-actor-roles": "ADMIN",
          "x-actor-id": "spoofed-admin",
        },
      },
    );

    const res = await handleGet(req, { service, authFn: unauth });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("12. returns 403 on spoofed cross-tenant headers and MEMBER write downgrade", async () => {
    const repo = new InMemoryNdaClickwrapRepository();
    const service = new NdaClickwrapService(repo, { hmacSecret: "rbac-key" });

    const crossTenantAuth = buildStrictMockAuth({
      userId: "user-beta",
      role: "ADMIN",
      teamId: "team-beta",
    });

    const spoofedReq = new Request(
      "https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate?teamId=team-alpha",
      {
        method: "GET",
        headers: {
          Authorization: "Bearer valid-user-beta",
          "x-tenant-id": "team-alpha",
          "x-actor-roles": "ADMIN",
          "x-actor-permissions": "ALL",
        },
      },
    );
    const spoofedRes = await handleGet(spoofedReq, {
      service,
      authFn: crossTenantAuth,
    });
    assert.equal(spoofedRes.status, 403);

    const memberAuth = buildStrictMockAuth({
      userId: "member-1",
      role: "MEMBER",
      teamId: "team-alpha",
    });

    const memberPostReq = new Request(
      "https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer valid-member-1",
          "x-actor-roles": "ADMIN",
        },
        body: JSON.stringify({
          teamId: "team-alpha",
          idempotencyKey: "member-try-1",
          documentId: "doc-900",
          ndaTitle: "Unauthorized Create",
          ndaBody: "Denied",
          ruleDag: VALID_DAG,
        }),
      },
    );
    const memberPostRes = await handlePost(memberPostReq, {
      service,
      authFn: memberAuth,
    });
    assert.equal(memberPostRes.status, 403);

    const managerAuth = buildStrictMockAuth({
      userId: "manager-1",
      role: "MANAGER",
      teamId: "team-alpha",
    });
    const managerDelReq = new Request(
      "https://docusend.test/api/v2/docusend_papermaker/inline-r33-nda-clickwrap-gate?teamId=team-alpha&policyId=pol-1",
      {
        method: "DELETE",
        headers: { Authorization: "Bearer valid-manager-1" },
      },
    );
    const managerDelRes = await handleDelete(managerDelReq, {
      service,
      authFn: managerAuth,
    });
    assert.equal(managerDelRes.status, 403);
  });
});
