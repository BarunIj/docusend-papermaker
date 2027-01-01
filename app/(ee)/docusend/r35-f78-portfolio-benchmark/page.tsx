import Panel from "@/components/portfolio-benchmark/portfolio-benchmark-panel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Portfolio benchmarks"
      path="/docusend/r35-f78-portfolio-benchmark"
      roles={["ADMIN"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
