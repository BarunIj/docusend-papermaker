import assert from "node:assert/strict";
import test from "node:test";

import { PrismaAgencyPortalRepository } from "../prisma-repository";

const createdAt = new Date("2026-01-01T00:00:00Z");
const configInput = {
  teamId: "agency-a",
  agencyName: "Agency A",
  customDomain: "portal.example.invalid",
  domainVerified: false,
  verificationToken: "test-fixture",
  hidePoweredBy: false,
  logoUrl: null,
  primaryColor: "#111827",
  customSenderDomain: null,
  senderVerified: false,
};
const workspaceInput = {
  agencyTeamId: "agency-a",
  clientName: "Client A",
  slug: "client",
  brandColor: null,
  customLogoUrl: null,
  active: true,
};
const config = {
  ...configInput,
  id: "config-a",
  version: 1,
  createdAt,
  updatedAt: createdAt,
};
const workspace = {
  ...workspaceInput,
  id: "workspace-a",
  version: 1,
  createdAt,
  updatedAt: createdAt,
};
type Client = NonNullable<
  ConstructorParameters<typeof PrismaAgencyPortalRepository>[0]
>;

test("agency config queries preserve tenant, creation fields, and optimistic version", async () => {
  const reads: unknown[] = [];
  const writes: unknown[] = [];
  let current = config;
  const client = {
    agencyPortalConfig: {
      async findUnique(args) {
        reads.push(args);
        return current;
      },
      async create(args) {
        assert.deepEqual(args, { data: { ...configInput, version: 1 } });
        return config;
      },
      async updateMany(args) {
        writes.push(args);
        const where = args.where as { teamId: string; version: number };
        if (
          where.teamId !== current.teamId ||
          where.version !== current.version
        ) {
          return { count: 0 };
        }
        current = { ...config, agencyName: "Updated", version: 2 };
        return { count: 1 };
      },
    },
    agencyClientWorkspace: {
      async findMany() {
        assert.fail("Unexpected workspace list");
      },
      async findUnique() {
        assert.fail("Unexpected workspace lookup");
      },
      async create() {
        assert.fail("Unexpected workspace write");
      },
    },
  } satisfies Client;
  const repository = new PrismaAgencyPortalRepository(client);
  assert.equal(await repository.createConfig(configInput), config);
  assert.equal(await repository.findConfigByTeamId(config.teamId), config);
  assert.equal(
    await repository.findConfigByCustomDomain(config.customDomain),
    config,
  );

  const changes = { agencyName: "Updated" };
  assert.equal(
    await repository.updateConfigWithVersion(config.teamId, 0, changes),
    null,
  );
  const updated = await repository.updateConfigWithVersion(
    config.teamId,
    1,
    changes,
  );
  assert.ok(updated);
  assert.equal(updated.agencyName, changes.agencyName);
  assert.equal(updated.version, 2);
  assert.deepEqual(reads, [
    { where: { teamId: config.teamId } },
    { where: { customDomain: config.customDomain } },
    { where: { teamId: config.teamId } },
  ]);
  assert.deepEqual(
    writes,
    [0, 1].map((version) => ({
      where: { teamId: config.teamId, version },
      data: { ...changes, version: { increment: 1 } },
    })),
  );
});

test("agency workspace queries scope identical slugs and lists to their tenant", async () => {
  const client = {
    agencyPortalConfig: {
      async findUnique() {
        assert.fail("Unexpected config lookup");
      },
      async create() {
        assert.fail("Unexpected config creation");
      },
      async updateMany() {
        assert.fail("Unexpected config update");
      },
    },
    agencyClientWorkspace: {
      async create(args) {
        assert.deepEqual(args, { data: { ...workspaceInput, version: 1 } });
        return workspace;
      },
      async findMany(args) {
        assert.deepEqual(args, {
          where: { agencyTeamId: workspace.agencyTeamId },
          orderBy: { createdAt: "asc" },
        });
        return [workspace];
      },
      async findUnique(args) {
        const key = args.where as {
          agencyTeamId_slug: { agencyTeamId: string; slug: string };
        };
        assert.deepEqual(args, {
          where: {
            agencyTeamId_slug: {
              agencyTeamId: key.agencyTeamId_slug.agencyTeamId,
              slug: workspace.slug,
            },
          },
        });
        return key.agencyTeamId_slug.agencyTeamId === workspace.agencyTeamId
          ? workspace
          : null;
      },
    },
  } satisfies Client;
  const repository = new PrismaAgencyPortalRepository(client);
  assert.equal(await repository.createWorkspace(workspaceInput), workspace);
  assert.deepEqual(
    await repository.listWorkspacesByAgencyTeamId(workspace.agencyTeamId),
    [workspace],
  );
  assert.equal(
    await repository.findWorkspaceBySlug(
      workspace.agencyTeamId,
      workspace.slug,
    ),
    workspace,
  );
  assert.equal(
    await repository.findWorkspaceBySlug("agency-b", workspace.slug),
    null,
  );
});
