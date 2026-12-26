import Panel from "@/components/feature-flags/FeatureFlagsPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Feature rollouts"
      path="/docusend/r35-f25-feature-flags"
    >
      {({ teamId, userId }) => <Panel teamId={teamId} userId={userId} />}
    </WorkspacePage>
  );
}
