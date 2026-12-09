import type { Dispatch, SetStateAction } from "react";

import LinkItem from "@/components/links/link-sheet/link-item";
import type { LinkUpgradeOptions } from "@/components/links/link-sheet/link-options";

export default function ConfidentialViewSection<
  T extends { enableConfidentialView: boolean },
>({
  data,
  setData,
  isAllowed,
  handleUpgradeStateChange,
}: {
  data: T;
  setData: Dispatch<SetStateAction<T>>;
  isAllowed: boolean;
  handleUpgradeStateChange: (options: LinkUpgradeOptions) => void;
}) {
  return (
    <div className="pb-5">
      <LinkItem
        title="Confidential view"
        tooltipContent="Keep the document covered unless a viewer holds to reveal it."
        enabled={data.enableConfidentialView}
        isAllowed={isAllowed}
        requiredPlan="business"
        action={() =>
          setData((current) => ({
            ...current,
            enableConfidentialView: !current.enableConfidentialView,
          }))
        }
        upgradeAction={() =>
          handleUpgradeStateChange({
            state: true,
            trigger: "link_sheet_confidential_view_section",
            plan: "Business",
            highlightItem: ["confidentialView"],
          })
        }
      />
    </div>
  );
}
