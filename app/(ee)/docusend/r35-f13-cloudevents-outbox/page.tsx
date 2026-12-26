import Panel from "@/components/cloudevents-outbox/CloudEventsOutboxPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Workflow deliveries"
      path="/docusend/r35-f13-cloudevents-outbox"
    >
      {({ teamId, userId }) => <Panel teamId={teamId} userId={userId} />}
    </WorkspacePage>
  );
}
