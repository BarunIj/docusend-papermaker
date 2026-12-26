import Panel from "@/components/dual-custody-release/DualCustodyReleasePanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Folder approvals"
      path="/docusend/r35-f59-dual-custody-release"
      roles={["ADMIN", "MANAGER"]}
    >
      {({ teamId, userId }) => <Panel teamId={teamId} userId={userId} />}
    </WorkspacePage>
  );
}
