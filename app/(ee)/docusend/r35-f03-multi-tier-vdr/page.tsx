import { MultiTierVdrPanel } from "@/components/multi-tier-vdr/MultiTierVdrPanel";
import {
  WorkspacePage,
  type WorkspaceParams,
} from "@/components/workspace-operations/WorkspacePage";

export const dynamic = "force-dynamic";
export default function Page(props: WorkspaceParams) {
  return (
    <WorkspacePage
      {...props}
      title="Room access tiers"
      path="/docusend/r35-f03-multi-tier-vdr"
      roles={["ADMIN", "MANAGER", "MEMBER"]}
    >
      {({ teamId, role }) => <MultiTierVdrPanel teamId={teamId} role={role} />}
    </WorkspacePage>
  );
}
