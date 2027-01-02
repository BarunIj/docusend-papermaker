import Panel from "@/components/page-anchored-qa/PageAnchoredQaPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Page questions"
      path="/docusend/r35-f63-page-anchored-qa"
      roles={["ADMIN", "MANAGER"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
