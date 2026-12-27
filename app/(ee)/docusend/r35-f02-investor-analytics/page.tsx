import Panel from "@/components/investor-analytics/InvestorAnalyticsPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Investor reading"
      path="/docusend/r35-f02-investor-analytics"
      roles={["ADMIN", "MANAGER"]}
    >
      {({ teamId }) => <Panel teamId={teamId} />}
    </WorkspacePage>
  );
}
