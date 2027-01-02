import Panel from "@/components/captable-sandbox/captable-sandbox-panel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Ownership scenarios"
      path="/docusend/r35-f68-captable-sandbox"
    >
      {({ teamId, userId }) => <Panel teamId={teamId} userId={userId} />}
    </WorkspacePage>
  );
}
