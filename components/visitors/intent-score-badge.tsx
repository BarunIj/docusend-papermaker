import { FlameIcon, SnowflakeIcon, ZapIcon } from "lucide-react";
import { toast } from "sonner";

import {
  buildHotLeadFollowUpDraft,
  calculateLeadIntentScore,
} from "@/lib/intent/intent-scoring";

import { Badge } from "@/components/ui/badge";
import { BadgeTooltip } from "@/components/ui/tooltip";

interface IntentScoreBadgeProps {
  totalDurationMs: number;
  completionRate: number;
  downloaded?: boolean;
  verifiedEmail?: boolean;
  viewerName?: string | null;
  viewerEmail?: string | null;
  documentName?: string;
}

export function IntentScoreBadge({
  totalDurationMs,
  completionRate,
  downloaded = false,
  verifiedEmail = false,
  viewerName,
  viewerEmail,
  documentName = "this document",
}: IntentScoreBadgeProps) {
  const result = calculateLeadIntentScore({
    totalDurationMs,
    completionRate,
    downloaded,
    verifiedEmail,
  });

  const handleCopyFollowUp = async () => {
    const draft = buildHotLeadFollowUpDraft({
      viewerName,
      viewerEmail,
      documentName,
      score: result.score,
    });
    const text = `Subject: ${draft.subject}\n\n${draft.body}`;
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Follow-up email draft copied to clipboard");
    } catch {
      toast.error("Could not copy follow-up draft");
    }
  };

  const tooltipContent = (
    <div className="max-w-xs space-y-1 text-xs">
      <div className="font-semibold">
        Intent Score: {result.score}/100 ({result.label})
      </div>
      {result.signals.length > 0 ? (
        <ul className="list-disc pl-4">
          {result.signals.map((signal) => (
            <li key={signal}>{signal}</li>
          ))}
        </ul>
      ) : (
        <p>Low engagement so far.</p>
      )}
      {result.isHotLead && (
        <p className="pt-1 text-muted-foreground">
          Click badge to copy personalized follow-up email.
        </p>
      )}
    </div>
  );

  const badgeStyle =
    result.tier === "on_fire" || result.tier === "hot"
      ? "border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400 cursor-pointer hover:bg-orange-500/20"
      : result.tier === "warm"
        ? "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400"
        : "border-muted bg-muted/50 text-muted-foreground";

  const Icon =
    result.tier === "on_fire" || result.tier === "hot"
      ? FlameIcon
      : result.tier === "warm"
        ? ZapIcon
        : SnowflakeIcon;

  return (
    <BadgeTooltip content={tooltipContent}>
      <button
        type="button"
        onClick={result.isHotLead ? handleCopyFollowUp : undefined}
        className="inline-flex items-center"
        aria-label={`Intent Score ${result.score} (${result.label})`}
      >
        <Badge variant="outline" className={`gap-1 ${badgeStyle}`}>
          <Icon className="h-3 w-3" />
          <span>
            {result.label} ({result.score})
          </span>
        </Badge>
      </button>
    </BadgeTooltip>
  );
}
