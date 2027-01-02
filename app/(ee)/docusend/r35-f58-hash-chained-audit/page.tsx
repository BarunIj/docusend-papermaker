import Panel from "@/components/hash-chained-audit/HashChainedAuditPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Audit history"
      path="/docusend/r35-f58-hash-chained-audit"
    >
      {({ teamId, userId }) => <Panel teamId={teamId} userId={userId} />}
    </WorkspacePage>
  );
}
