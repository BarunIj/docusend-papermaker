import type { Prisma } from "@prisma/client";
import assert from "node:assert/strict";
import test from "node:test";

import { recordAuditVersionChange } from "../api/version-change";

test("replacing an audited document invalidates evidence and only notifies opted-in current rooms", async () => {
  const updates: unknown[] = [];
  const tx = {
    auditDocument: {
      findMany: async ({ where }: { where: unknown }) => {
        assert.deepEqual(where, {
          teamId: "team",
          documentId: "doc",
          versionId: { not: "version-2" },
          status: { not: "STALE" },
        });
        return [
          {
            id: "source-1",
            versionId: "version-1",
            auditId: "audit-1",
            audit: {
              dataroomId: "current",
              settings: { notifyVersionChanges: true },
            },
          },
          {
            id: "source-2",
            versionId: "version-1",
            auditId: "audit-2",
            audit: {
              dataroomId: "removed",
              settings: { notifyVersionChanges: true },
            },
          },
          {
            id: "source-3",
            versionId: "version-1",
            auditId: "audit-3",
            audit: { dataroomId: "opted-out", settings: {} },
          },
        ];
      },
      updateMany: async (query: unknown) => updates.push(query),
    },
    auditFinding: { updateMany: async (query: unknown) => updates.push(query) },
    auditChecklistItem: {
      updateMany: async (query: unknown) => updates.push(query),
    },
    dataroomDocument: {
      findMany: async () => [
        { dataroomId: "current" },
        { dataroomId: "opted-out" },
      ],
    },
    intelligenceNotification: {
      createMany: async (query: {
        skipDuplicates: boolean;
        data: { payload: unknown; teamId: string }[];
      }) => {
        assert.equal(query.skipDuplicates, true);
        assert.equal(query.data.length, 1);
        assert.equal(query.data[0].teamId, "team");
        assert.deepEqual(query.data[0].payload, {
          documentId: "doc",
          dataroomId: "current",
          versionId: "version-2",
        });
      },
    },
  } as unknown as Prisma.TransactionClient;
  await recordAuditVersionChange(tx, "team", "doc", "version-2");
  assert.equal(updates.length, 3);
  assert.match(JSON.stringify(updates), /"verifiedVersionIds":\[\]/);
  assert.match(JSON.stringify(updates), /"stale":true/);
});
