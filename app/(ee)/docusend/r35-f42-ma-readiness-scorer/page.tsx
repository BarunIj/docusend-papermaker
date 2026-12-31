import Panel from "@/components/ma-readiness-scorer/MaReadinessScorerPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Room readiness"
      path="/docusend/r35-f42-ma-readiness-scorer"
      roles={["ADMIN", "MANAGER"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
