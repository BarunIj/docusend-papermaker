import Panel from "@/components/version-diff-overlay/VersionDiffOverlayPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Version comparison"
      path="/docusend/r35-f50-version-diff-overlay"
      roles={["ADMIN", "MANAGER"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
