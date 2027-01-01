import Panel from "@/components/ghost-buyer-alert/GhostBuyerAlertPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Buyer activity alerts"
      path="/docusend/r35-f45-ghost-buyer-alert"
      roles={["ADMIN"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
