import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import { EnvConfigError } from "@/lib/api/v2/docusend-env";

import {
  handleGetAgencyPortal,
  handlePutAgencyPortal,
} from "../../../app/api/v2/teams/[teamId]/agency-portal/handlers";
import {
  handleGetAgencyWorkspaces,
  handlePostAgencyWorkspace,
} from "../../../app/api/v2/teams/[teamId]/agency-portal/workspaces/handlers";
import {
  deriveDomainVerificationToken,
  signAgencyPortalPayload,
  verifyAgencyPortalPayload,
  verifyDomainVerificationToken,
} from "../crypto";
import {
  createDnsVerificationToken,
  validateHostname,
  verifyDnsTxtRecord,
} from "../domain-verifier";
import type {
  AgencyPortalRepository,
  CreatePortalConfigRepoData,
  CreateWorkspaceRepoData,
  UpdatePortalConfigRepoData,
} from "../prisma-repository";
import { AgencyPortalService } from "../service";
import {
  type AgencyClientWorkspaceRecord,
  type AgencyPortalConfigRecord,
  AgencyPortalError,
} from "../types";

class InMemoryAgencyPortalRepository implements AgencyPortalRepository {
  private readonly configs = new Map<string, AgencyPortalConfigRecord>();
  private readonly workspaces = new Map<string, AgencyClientWorkspaceRecord>();
  private idCounter = 1;

  public async findConfigByTeamId(
    teamId: string,
  ): Promise<AgencyPortalConfigRecord | null> {
    const record = this.configs.get(teamId);
    return record ? { ...record } : null;
  }

  public async findConfigByCustomDomain(
    customDomain: string,
  ): Promise<AgencyPortalConfigRecord | null> {
    const all = Array.from(this.configs.values());
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].customDomain === customDomain) {
        return { ...all[i] };
      }
    }
    return null;
  }

  public async createConfig(
    data: CreatePortalConfigRepoData,
  ): Promise<AgencyPortalConfigRecord> {
    const now = new Date();
    const created: AgencyPortalConfigRecord = {
      id: `cfg_${this.idCounter++}`,
      teamId: data.teamId,
      agencyName: data.agencyName,
      customDomain: data.customDomain,
      domainVerified: data.domainVerified,
      verificationToken: data.verificationToken,
      hidePoweredBy: data.hidePoweredBy,
      logoUrl: data.logoUrl,
      primaryColor: data.primaryColor,
      customSenderDomain: data.customSenderDomain,
      senderVerified: data.senderVerified,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.configs.set(data.teamId, created);
    return { ...created };
  }

  public async updateConfigWithVersion(
    teamId: string,
    expectedVersion: number,
    data: UpdatePortalConfigRepoData,
  ): Promise<AgencyPortalConfigRecord | null> {
    const existing = this.configs.get(teamId);
    if (!existing || existing.version !== expectedVersion) {
      return null;
    }

    const updated: AgencyPortalConfigRecord = {
      ...existing,
      agencyName:
        data.agencyName !== undefined ? data.agencyName : existing.agencyName,
      customDomain:
        data.customDomain !== undefined
          ? data.customDomain
          : existing.customDomain,
      domainVerified:
        data.domainVerified !== undefined
          ? data.domainVerified
          : existing.domainVerified,
      verificationToken:
        data.verificationToken !== undefined
          ? data.verificationToken
          : existing.verificationToken,
      hidePoweredBy:
        data.hidePoweredBy !== undefined
          ? data.hidePoweredBy
          : existing.hidePoweredBy,
      logoUrl: data.logoUrl !== undefined ? data.logoUrl : existing.logoUrl,
      primaryColor:
        data.primaryColor !== undefined
          ? data.primaryColor
          : existing.primaryColor,
      customSenderDomain:
        data.customSenderDomain !== undefined
          ? data.customSenderDomain
          : existing.customSenderDomain,
      senderVerified:
        data.senderVerified !== undefined
          ? data.senderVerified
          : existing.senderVerified,
      version: existing.version + 1,
      updatedAt: new Date(),
    };

    this.configs.set(teamId, updated);
    return { ...updated };
  }

  public async listWorkspacesByAgencyTeamId(
    agencyTeamId: string,
  ): Promise<AgencyClientWorkspaceRecord[]> {
    const all = Array.from(this.workspaces.values());
    const matched: AgencyClientWorkspaceRecord[] = [];
    for (let i = 0; i < all.length; i += 1) {
      if (all[i].agencyTeamId === agencyTeamId) {
        matched.push({ ...all[i] });
      }
    }
    return matched;
  }

  public async findWorkspaceBySlug(
    agencyTeamId: string,
    slug: string,
  ): Promise<AgencyClientWorkspaceRecord | null> {
    const key = `${agencyTeamId}::${slug}`;
    const found = this.workspaces.get(key);
    return found ? { ...found } : null;
  }

  public async createWorkspace(
    data: CreateWorkspaceRepoData,
  ): Promise<AgencyClientWorkspaceRecord> {
    const now = new Date();
    const created: AgencyClientWorkspaceRecord = {
      id: `ws_${this.idCounter++}`,
      agencyTeamId: data.agencyTeamId,
      clientName: data.clientName,
      slug: data.slug,
      brandColor: data.brandColor,
      customLogoUrl: data.customLogoUrl,
      active: data.active,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.workspaces.set(`${data.agencyTeamId}::${data.slug}`, created);
    return { ...created };
  }
}

class TestAuthError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  public constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

interface SessionActor {
  actorId: string;
  memberships: Record<string, "ADMIN" | "MANAGER" | "MEMBER">;
}

function createStrictRequireTeamAuth(sessions: Record<string, SessionActor>) {
  return async (params: {
    request: Request;
    teamId: string;
    allowedRoles?: readonly string[];
  }) => {
    const authHeader = params.request.headers.get("authorization");
    const hasSpoofHeaders =
      params.request.headers.has("x-tenant-id") ||
      params.request.headers.has("x-actor-roles") ||
      params.request.headers.has("x-actor-permissions") ||
      params.request.headers.has("x-actor-id");

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      if (hasSpoofHeaders) {
        throw new TestAuthError(
          403,
          "SPOOFED_AUTH_HEADERS",
          "Untrusted tenant or role headers are not accepted for authentication.",
        );
      }
      throw new TestAuthError(
        401,
        "UNAUTHENTICATED",
        "Authentication is required.",
      );
    }

    const token = authHeader.slice("Bearer ".length).trim();
    const actor = sessions[token];
    if (!actor) {
      throw new TestAuthError(
        401,
        "INVALID_SESSION",
        "Session token is invalid.",
      );
    }

    const role = actor.memberships[params.teamId];
    if (!role) {
      throw new TestAuthError(
        403,
        "FORBIDDEN_TENANT",
        "Actor is not a member of the requested team.",
      );
    }

    if (
      params.allowedRoles &&
      params.allowedRoles.length > 0 &&
      params.allowedRoles.indexOf(role) === -1
    ) {
      throw new TestAuthError(
        403,
        "INSUFFICIENT_ROLE",
        `Role ${role} is not permitted for this action.`,
      );
    }

    return {
      actorId: actor.actorId,
      teamId: params.teamId,
      role,
    };
  };
}

describe("AgencyPortal domain verifier", () => {
  it("validates public RFC hostnames and rejects localhost, IP literals, internal TLDs, and path traversal", () => {
    assert.equal(
      validateHostname("Portal.AcmeAgency.COM."),
      "portal.acmeagency.com",
    );

    const invalidHosts = [
      "localhost",
      "127.0.0.1",
      "192.168.1.10",
      "portal.internal",
      "app.local",
      "portal.acme.com/../../etc/passwd",
      "http://portal.acme.com",
      "bad..domain.com",
      "-leading.acme.com",
    ];

    for (let i = 0; i < invalidHosts.length; i += 1) {
      assert.throws(
        () => validateHostname(invalidHosts[i]),
        (err: unknown) =>
          err instanceof AgencyPortalError &&
          err.httpStatus === 400 &&
          err.code === "INVALID_HOSTNAME",
      );
    }
  });

  it("generates deterministic HMAC-SHA256 tokens and verifies TXT records in constant time", () => {
    const tokenA = createDnsVerificationToken(
      "team_agency_1",
      "portal.acme.com",
      "test-secret-key",
    );
    const tokenB = createDnsVerificationToken(
      "team_agency_1",
      "PORTAL.ACME.COM.",
      "test-secret-key",
    );
    assert.equal(tokenA, tokenB);
    assert.ok(tokenA.startsWith("docusend-agency-verify="));

    assert.equal(
      verifyDnsTxtRecord(tokenA, ["v=spf1 ~all", `"${tokenA}"`]),
      true,
    );

    const tampered = `${tokenA.slice(0, tokenA.length - 1)}${
      tokenA.endsWith("0") ? "1" : "0"
    }`;
    assert.equal(verifyDnsTxtRecord(tokenA, [tampered]), false);
    assert.equal(verifyDnsTxtRecord(tokenA, ["short-token"]), false);
  });
});

describe("AgencyPortal crypto helpers", () => {
  it("derives and verifies domain verification tokens with constant-time comparison", () => {
    const secret = "agency-portal-test-secret-key-123456";
    const tokenA = deriveDomainVerificationToken(
      "team_alpha",
      "portal.acme.com",
      secret,
    );
    const tokenB = deriveDomainVerificationToken(
      "team_alpha",
      "PORTAL.ACME.COM.",
      secret,
    );

    assert.equal(tokenA, tokenB);
    assert.ok(tokenA.startsWith("docusend-agency-verify="));
    assert.equal(
      verifyDomainVerificationToken(
        "team_alpha",
        "portal.acme.com",
        tokenA,
        secret,
      ),
      true,
    );

    const tampered = `${tokenA.slice(0, -1)}${tokenA.endsWith("a") ? "b" : "a"}`;
    assert.equal(
      verifyDomainVerificationToken(
        "team_alpha",
        "portal.acme.com",
        tampered,
        secret,
      ),
      false,
    );
    assert.equal(
      verifyDomainVerificationToken(
        "team_beta",
        "portal.acme.com",
        tokenA,
        secret,
      ),
      false,
    );
    assert.equal(
      verifyDomainVerificationToken(
        "team_alpha",
        "portal.acme.com",
        "short",
        secret,
      ),
      false,
    );
  });

  it("signs and verifies canonical JSON payloads and rejects tampering", () => {
    const secret = "agency-portal-payload-secret-key-987654";
    const sig1 = signAgencyPortalPayload(
      { b: 2, a: "alpha", nested: { z: true, y: 1 } },
      secret,
    );
    const sig2 = signAgencyPortalPayload(
      { nested: { y: 1, z: true }, a: "alpha", b: 2 },
      secret,
    );
    assert.equal(sig1, sig2);

    assert.equal(
      verifyAgencyPortalPayload(
        { a: "alpha", b: 2, nested: { y: 1, z: true } },
        sig1,
        secret,
      ),
      true,
    );
    assert.equal(
      verifyAgencyPortalPayload(
        { a: "alpha", b: 3, nested: { y: 1, z: true } },
        sig1,
        secret,
      ),
      false,
    );
    assert.equal(
      verifyAgencyPortalPayload(
        { a: "alpha", b: 2, nested: { y: 1, z: true } },
        `${sig1.slice(0, -1)}${sig1.endsWith("0") ? "1" : "0"}`,
        secret,
      ),
      false,
    );
  });

  it("fails closed with EnvConfigError when signing secret env vars are missing", () => {
    const prevSigning = process.env.AGENCY_PORTAL_SIGNING_SECRET;
    const prevVerify = process.env.AGENCY_PORTAL_VERIFICATION_SECRET;
    delete process.env.AGENCY_PORTAL_SIGNING_SECRET;
    delete process.env.AGENCY_PORTAL_VERIFICATION_SECRET;
    try {
      assert.throws(
        () => deriveDomainVerificationToken("team_alpha", "portal.acme.com"),
        (err: unknown) => err instanceof EnvConfigError,
      );
      assert.throws(
        () => signAgencyPortalPayload({ teamId: "team_alpha" }),
        (err: unknown) => err instanceof EnvConfigError,
      );
    } finally {
      if (prevSigning !== undefined) {
        process.env.AGENCY_PORTAL_SIGNING_SECRET = prevSigning;
      }
      if (prevVerify !== undefined) {
        process.env.AGENCY_PORTAL_VERIFICATION_SECRET = prevVerify;
      }
    }
  });
});

describe("AgencyPortalService", () => {
  it("creates portal config, toggles white-label branding, verifies DNS TXT, and enforces optimistic lock 409", async () => {
    const repository = new InMemoryAgencyPortalRepository();
    const service = new AgencyPortalService({
      repository,
      verificationSecret: "unit-test-hmac-secret",
    });

    const created = await service.upsertPortalConfig("team_alpha", {
      agencyName: "Alpha Advisory",
      customDomain: "docs.alphaadvisory.com",
      customSenderDomain: "mail.alphaadvisory.com",
      hidePoweredBy: true,
      primaryColor: "#0f172a",
      logoUrl: "https://cdn.alphaadvisory.com/logo.png",
    });

    assert.equal(created.teamId, "team_alpha");
    assert.equal(created.hidePoweredBy, true);
    assert.equal(created.domainVerified, false);
    assert.equal(created.version, 1);
    assert.ok(created.verificationToken.startsWith("docusend-agency-verify="));

    const failedVerify = await service.verifyCustomDomain("team_alpha", [
      "docusend-agency-verify=0000000000000000000000000000000000000000000000000000000000000000",
    ]);
    assert.equal(failedVerify.verified, false);
    assert.equal(failedVerify.config.domainVerified, false);

    const verified = await service.verifyCustomDomain("team_alpha", [
      created.verificationToken,
    ]);
    assert.equal(verified.verified, true);
    assert.equal(verified.config.domainVerified, true);
    assert.equal(verified.config.version, 2);

    const repeated = await service.verifyCustomDomain("team_alpha", [
      created.verificationToken,
    ]);
    assert.equal(repeated.verified, true);
    assert.equal(repeated.config.version, verified.config.version);
    await assert.rejects(
      () => service.verifyCustomDomain("team_other", []),
      (error: unknown) =>
        error instanceof AgencyPortalError &&
        error.httpStatus === 404 &&
        error.code === "PORTAL_CONFIG_NOT_FOUND",
    );

    await assert.rejects(
      () =>
        service.upsertPortalConfig("team_alpha", {
          agencyName: "Alpha Advisory Stale Update",
          expectedVersion: 1,
        }),
      (err: unknown) =>
        err instanceof AgencyPortalError &&
        err.httpStatus === 409 &&
        err.code === "VERSION_CONFLICT",
    );

    const updated = await service.upsertPortalConfig("team_alpha", {
      agencyName: "Alpha Advisory v2",
      hidePoweredBy: false,
      expectedVersion: 2,
    });
    assert.equal(updated.version, 3);
    assert.equal(updated.hidePoweredBy, false);
    assert.equal(updated.domainVerified, true);
  });

  it("enforces client workspace slug uniqueness (409) and strict cross-tenant isolation", async () => {
    const repository = new InMemoryAgencyPortalRepository();
    const service = new AgencyPortalService({ repository });

    const wsA1 = await service.createClientWorkspace("team_alpha", {
      clientName: "Northstar Capital",
      slug: "northstar",
      brandColor: "#1d4ed8",
    });
    assert.equal(wsA1.agencyTeamId, "team_alpha");
    assert.equal(wsA1.slug, "northstar");

    await assert.rejects(
      () =>
        service.createClientWorkspace("team_alpha", {
          clientName: "Northstar Duplicate",
          slug: "NORTHSTAR",
        }),
      (err: unknown) =>
        err instanceof AgencyPortalError &&
        err.httpStatus === 409 &&
        err.code === "WORKSPACE_SLUG_CONFLICT",
    );

    const wsB1 = await service.createClientWorkspace("team_beta", {
      clientName: "Northstar Beta Client",
      slug: "northstar",
    });
    assert.equal(wsB1.agencyTeamId, "team_beta");

    const alphaList = await service.listClientWorkspaces("team_alpha");
    const betaList = await service.listClientWorkspaces("team_beta");

    assert.equal(alphaList.length, 1);
    assert.equal(alphaList[0].id, wsA1.id);
    assert.equal(betaList.length, 1);
    assert.equal(betaList[0].id, wsB1.id);
  });
});

describe("AgencyPortal API handlers authorization & tenant isolation", () => {
  const sessions: Record<string, SessionActor> = {
    "token-admin-alpha": {
      actorId: "user_admin_alpha",
      memberships: { team_alpha: "ADMIN" },
    },
    "token-member-alpha": {
      actorId: "user_member_alpha",
      memberships: { team_alpha: "MEMBER" },
    },
    "token-admin-beta": {
      actorId: "user_admin_beta",
      memberships: { team_beta: "ADMIN" },
    },
  };

  it("returns 401 for anonymous requests and 403 for spoofed tenant/role headers", async () => {
    const repository = new InMemoryAgencyPortalRepository();
    const requireTeamAuthFn = createStrictRequireTeamAuth(sessions) as never;

    const anonReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
      { method: "GET" },
    );
    const anonRes = await handleGetAgencyPortal(anonReq, "team_alpha", {
      repository,
      requireTeamAuthFn,
    });
    assert.equal(anonRes.status, 401);

    const spoofedReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "team_alpha",
          "x-actor-roles": "ADMIN",
          "x-actor-id": "user_admin_alpha",
        },
        body: JSON.stringify({ agencyName: "Spoofed Agency" }),
      },
    );
    const spoofedRes = await handlePutAgencyPortal(spoofedReq, "team_alpha", {
      repository,
      requireTeamAuthFn,
    });
    assert.equal(spoofedRes.status, 403);
  });

  it("returns 403 for cross-tenant access and MEMBER attempting PUT, and 200/201 for authorized ADMIN", async (t) => {
    const previous = process.env.AGENCY_PORTAL_VERIFICATION_SECRET;
    process.env.AGENCY_PORTAL_VERIFICATION_SECRET = randomUUID();
    t.after(() => {
      if (previous === undefined)
        delete process.env.AGENCY_PORTAL_VERIFICATION_SECRET;
      else process.env.AGENCY_PORTAL_VERIFICATION_SECRET = previous;
    });
    const repository = new InMemoryAgencyPortalRepository();
    const requireTeamAuthFn = createStrictRequireTeamAuth(sessions) as never;

    const crossTenantReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
      {
        method: "GET",
        headers: {
          authorization: "Bearer token-admin-beta",
          "x-tenant-id": "team_alpha",
        },
      },
    );
    const crossTenantRes = await handleGetAgencyPortal(
      crossTenantReq,
      "team_alpha",
      { repository, requireTeamAuthFn },
    );
    assert.equal(crossTenantRes.status, 403);

    const memberPutReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
      {
        method: "PUT",
        headers: {
          authorization: "Bearer token-member-alpha",
          "content-type": "application/json",
        },
        body: JSON.stringify({ agencyName: "Unauthorized Member Edit" }),
      },
    );
    const memberPutRes = await handlePutAgencyPortal(
      memberPutReq,
      "team_alpha",
      { repository, requireTeamAuthFn },
    );
    assert.equal(memberPutRes.status, 403);

    for (const body of [
      "{",
      "null",
      "[]",
      '{"action":"verify-domain","dnsRecords":42}',
    ]) {
      const response = await handlePutAgencyPortal(
        new Request(
          "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
          {
            method: "PUT",
            headers: {
              authorization: "Bearer token-admin-alpha",
              "content-type": "application/json",
            },
            body,
          },
        ),
        "team_alpha",
        { repository, requireTeamAuthFn },
      );
      assert.equal(response.status, 400, body);
      assert.equal(
        (await response.json()).error.code,
        body.includes("dnsRecords") ? "SERVER_DNS_REQUIRED" : "INVALID_INPUT",
      );
    }

    const adminPutReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
      {
        method: "PUT",
        headers: {
          authorization: "Bearer token-admin-alpha",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          agencyName: "Alpha White-Label Studio",
          customDomain: "portal.alphastudio.io",
          hidePoweredBy: true,
        }),
      },
    );
    const adminPutRes = await handlePutAgencyPortal(adminPutReq, "team_alpha", {
      repository,
      requireTeamAuthFn,
    });
    assert.equal(adminPutRes.status, 200);
    const putJson = (await adminPutRes.json()) as {
      config: AgencyPortalConfigRecord;
    };
    assert.equal(putJson.config.agencyName, "Alpha White-Label Studio");
    assert.equal(putJson.config.hidePoweredBy, true);

    const memberGetReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal",
      {
        method: "GET",
        headers: { authorization: "Bearer token-member-alpha" },
      },
    );
    const memberGetRes = await handleGetAgencyPortal(
      memberGetReq,
      "team_alpha",
      { repository, requireTeamAuthFn },
    );
    assert.equal(memberGetRes.status, 200);

    const adminPostWsReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal/workspaces",
      {
        method: "POST",
        headers: {
          authorization: "Bearer token-admin-alpha",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          clientName: "Vertex Labs",
          slug: "vertex-labs",
          brandColor: "#2563eb",
        }),
      },
    );
    const adminPostWsRes = await handlePostAgencyWorkspace(
      adminPostWsReq,
      "team_alpha",
      { repository, requireTeamAuthFn },
    );
    assert.equal(adminPostWsRes.status, 201);
    const wsJson = (await adminPostWsRes.json()) as {
      workspace: AgencyClientWorkspaceRecord;
    };
    assert.equal(wsJson.workspace.slug, "vertex-labs");

    const createWorkspace = (body: string) =>
      handlePostAgencyWorkspace(
        new Request(
          "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal/workspaces",
          {
            method: "POST",
            headers: {
              authorization: "Bearer token-admin-alpha",
              "content-type": "application/json",
            },
            body,
          },
        ),
        "team_alpha",
        { repository, requireTeamAuthFn },
      );

    for (const body of ["{", "null", "[]", "42"]) {
      const response = await createWorkspace(body);
      assert.equal(response.status, 400, body);
      assert.equal((await response.json()).error.code, "INVALID_INPUT");
    }

    const duplicate = await createWorkspace(
      JSON.stringify({
        clientName: "Duplicate Vertex",
        slug: "vertex-labs",
        brandColor: null,
        customLogoUrl: null,
        active: false,
      }),
    );
    assert.equal(duplicate.status, 409);
    assert.equal(
      (await duplicate.json()).error.code,
      "WORKSPACE_SLUG_CONFLICT",
    );

    const listWsReq = new Request(
      "https://app.docusend.test/api/v2/teams/team_alpha/agency-portal/workspaces",
      {
        method: "GET",
        headers: { authorization: "Bearer token-admin-alpha" },
      },
    );
    const listWsRes = await handleGetAgencyWorkspaces(listWsReq, "team_alpha", {
      repository,
      requireTeamAuthFn,
    });
    assert.equal(listWsRes.status, 200);
    const listJson = (await listWsRes.json()) as {
      workspaces: AgencyClientWorkspaceRecord[];
    };
    assert.equal(listJson.workspaces.length, 1);
    assert.equal(listJson.workspaces[0].slug, "vertex-labs");
  });
});
