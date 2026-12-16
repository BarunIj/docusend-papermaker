export type IntentTier = "cold" | "warm" | "hot" | "on_fire";

export interface IntentScoringInput {
  /** Total time spent viewing the document or dataroom in milliseconds */
  totalDurationMs: number;
  /** Percentage of pages viewed (0-100) */
  completionRate: number;
  /** Dwell time on high-intent pages (e.g., Pricing, Financials, Terms) in ms */
  highIntentPageDwellMs?: number;
  /** Number of separate visits/sessions by this viewer */
  repeatVisits?: number;
  /** Whether the viewer downloaded the document */
  downloaded?: boolean;
  /** Whether the viewer's email was verified */
  verifiedEmail?: boolean;
  /** Score threshold (1-100) required to classify as a hot lead (default: 70) */
  threshold?: number;
}

export interface IntentScoreBreakdown {
  dwellPoints: number;
  completionPoints: number;
  highIntentPagePoints: number;
  repeatVisitPoints: number;
  downloadPoints: number;
  verifiedEmailPoints: number;
}

export interface IntentScoreResult {
  score: number;
  tier: IntentTier;
  label: string;
  isHotLead: boolean;
  threshold: number;
  signals: string[];
  breakdown: IntentScoreBreakdown;
}

export interface HotLeadFollowUpInput {
  viewerName?: string | null;
  viewerEmail?: string | null;
  documentName: string;
  topPages?: number[];
  score: number;
}

export interface HotLeadFollowUpDraft {
  subject: string;
  body: string;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Pure-logic lead intent scoring engine (0-100).
 * Designed for zero-cost real-time scoring on every page/view event.
 */
export function calculateLeadIntentScore(
  input: IntentScoringInput,
): IntentScoreResult {
  const threshold = clamp(input.threshold ?? 70, 1, 100);
  const totalDurationMs = Math.max(0, input.totalDurationMs || 0);
  const completionRate = clamp(input.completionRate || 0, 0, 100);
  const highIntentPageDwellMs = Math.max(0, input.highIntentPageDwellMs || 0);
  const repeatVisits = Math.max(1, Math.floor(input.repeatVisits || 1));
  const downloaded = Boolean(input.downloaded);
  const verifiedEmail = Boolean(input.verifiedEmail);

  // 1. Dwell time (up to 30 pts): 180s+ reaches full 30 pts
  const durationSeconds = totalDurationMs / 1000;
  const dwellPoints = Math.round(clamp(durationSeconds / 180, 0, 1) * 30);

  // 2. Completion rate (up to 25 pts)
  const completionPoints = Math.round((completionRate / 100) * 25);

  // 3. High-intent page dwell (up to 20 pts)
  const highIntentSeconds = highIntentPageDwellMs / 1000;
  let highIntentPagePoints = 0;
  if (highIntentSeconds >= 60) {
    highIntentPagePoints = 20;
  } else if (highIntentSeconds >= 30) {
    highIntentPagePoints = 12;
  } else if (highIntentSeconds > 0) {
    highIntentPagePoints = 6;
  }

  // 4. Repeat visits (up to 15 pts)
  let repeatVisitPoints = 0;
  if (repeatVisits >= 3) {
    repeatVisitPoints = 15;
  } else if (repeatVisits === 2) {
    repeatVisitPoints = 8;
  }

  // 5. High-conviction actions (up to 10 pts)
  const downloadPoints = downloaded ? 5 : 0;
  const verifiedEmailPoints = verifiedEmail ? 5 : 0;

  const score = clamp(
    dwellPoints +
      completionPoints +
      highIntentPagePoints +
      repeatVisitPoints +
      downloadPoints +
      verifiedEmailPoints,
    0,
    100,
  );

  let tier: IntentTier = "cold";
  let label = "Cold";
  if (score >= 85 && score >= threshold) {
    tier = "on_fire";
    label = "On Fire";
  } else if (score >= threshold) {
    tier = "hot";
    label = "Hot Lead";
  } else if (score >= 40) {
    tier = "warm";
    label = "Warm";
  }

  const signals: string[] = [];
  if (durationSeconds >= 60) {
    const mins = Math.floor(Math.round(durationSeconds) / 60);
    const secs = Math.round(durationSeconds) % 60;
    signals.push(
      mins > 0 ? `${mins}m ${secs}s total dwell` : `${secs}s total dwell`,
    );
  }
  if (completionRate >= 80) {
    signals.push(`${Math.round(completionRate)}% document read`);
  }
  if (highIntentSeconds >= 30) {
    signals.push(`${Math.round(highIntentSeconds)}s on key pages`);
  }
  if (repeatVisits >= 2) {
    signals.push(`${repeatVisits} visits`);
  }
  if (downloaded) {
    signals.push("Downloaded file");
  }
  if (verifiedEmail) {
    signals.push("Verified email");
  }

  return {
    score,
    tier,
    label,
    isHotLead: score >= threshold,
    threshold,
    signals,
    breakdown: {
      dwellPoints,
      completionPoints,
      highIntentPagePoints,
      repeatVisitPoints,
      downloadPoints,
      verifiedEmailPoints,
    },
  };
}

/**
 * Generates a ready-to-send personalized follow-up email draft
 * referencing the viewer's engagement and top lingered pages.
 */
export function buildHotLeadFollowUpDraft(
  input: HotLeadFollowUpInput,
): HotLeadFollowUpDraft {
  const firstName =
    input.viewerName?.trim().split(/\s+/)[0] ||
    input.viewerEmail?.split("@")[0]?.split(/\s+/)[0] ||
    "there";

  const pages = (input.topPages || []).filter(
    (p) => Number.isSafeInteger(p) && p > 0,
  );
  const pageClause =
    pages.length > 0
      ? ` — especially ${pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.join(", ")}`}`
      : "";

  const title = input.documentName.replace(/[\r\n]+/g, " ").trim();
  const subject = `Quick follow-up on ${title}`;
  const body = [
    `Hi ${firstName},`,
    "",
    `Thanks for taking the time to review ${title}${pageClause}.`,
    "",
    `I wanted to share a quick note in case any questions came up around next steps, pricing, or timeline. Happy to jump on a brief 10-minute call this week if helpful.`,
    "",
    `Best,`,
  ].join("\n");

  return { subject, body };
}
