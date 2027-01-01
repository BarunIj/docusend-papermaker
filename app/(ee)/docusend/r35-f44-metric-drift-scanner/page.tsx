import Panel from "@/components/metric-drift-scanner/MetricDriftScannerPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Metric comparisons"
      path="/docusend/r35-f44-metric-drift-scanner"
      roles={["ADMIN", "MANAGER"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
