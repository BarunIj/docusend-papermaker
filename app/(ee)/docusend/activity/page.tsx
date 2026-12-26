import prisma from "@/lib/prisma";

import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function ActivityPage(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      path="/docusend/activity"
      title="Recent changes"
      roles={["ADMIN", "MANAGER", "MEMBER"]}
    >
      {async ({ teamId, userId }) => {
        const receipts = await prisma.workspaceReceipt.findMany({
          where: { teamId, actorId: userId },
          take: 25,
          orderBy: [{ createdAt: "desc" }, { key: "desc" }],
          select: {
            createdAt: true,
            feature: true,
            revision: true,
            target: true,
          },
        });
        return (
          <>
            <p className="mb-4 text-slate-600">
              Your last 25 confirmed tool changes in this workspace
            </p>
            {!receipts.length ? (
              <p>No confirmed changes yet.</p>
            ) : (
              <ol className="divide-y">
                {receipts.map((r, i) => (
                  <li key={i} className="py-3">
                    <strong>{r.feature}</strong> · Revision {r.revision}
                    <p>{r.target}</p>
                    <time className="text-sm text-slate-600">
                      {r.createdAt.toISOString()}
                    </time>
                  </li>
                ))}
              </ol>
            )}
          </>
        );
      }}
    </WorkspacePage>
  );
}
