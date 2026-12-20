import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F19" as const;

export const EVENT_TYPE =
  "com.signet.r35.zero_friction_importer_interactive_templates.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/onboarding-templates" as const;

export const ONBOARDING_PROGRESS_STATUSES = [
  "DRAFT",
  "IMPORTING",
  "COMPLETED",
  "DEGRADED",
] as const;

export type OnboardingProgressStatus =
  (typeof ONBOARDING_PROGRESS_STATUSES)[number];

export const ONBOARDING_SOURCE_SYSTEMS = [
  "csv",
  "notion",
  "google_drive",
  "dropbox",
  "docusign",
  "pandadoc",
  "hubspot",
  "salesforce",
  "manual",
] as const;

export type OnboardingSourceSystem = (typeof ONBOARDING_SOURCE_SYSTEMS)[number];

export type OnboardingPatchAction =
  "advance" | "update" | "mark_degraded" | "recover";

export type OnboardingEventAction =
  "created" | "advanced" | "updated" | "degraded" | "recovered" | "deleted";

export interface InteractiveTemplatePreset {
  slug: string;
  name: string;
  description: string;
  defaultSteps: number;
  recommendedSource: OnboardingSourceSystem;
  stepLabels: readonly string[];
}

export const INTERACTIVE_TEMPLATE_PRESETS: readonly InteractiveTemplatePreset[] =
  [
    {
      slug: "fundraising-data-room",
      name: "Fundraising Data Room",
      description:
        "Import pitch decks, financials, and cap tables into a structured investor room.",
      defaultSteps: 4,
      recommendedSource: "google_drive",
      stepLabels: [
        "Connect Source",
        "Map Folders",
        "Apply Watermarks & NDA",
        "Publish Room",
      ],
    },
    {
      slug: "sales-proposal-kit",
      name: "Sales Proposal Kit",
      description:
        "Migrate active deal collateral and pricing sheets with instant viewer tracking.",
      defaultSteps: 4,
      recommendedSource: "hubspot",
      stepLabels: [
        "Select CRM Pipeline",
        "Import Collateral",
        "Configure Interactive Links",
        "Verify & Go Live",
      ],
    },
    {
      slug: "nda-quick-start",
      name: "NDA Quick-Start Bundle",
      description:
        "Upload standard NDAs and enable one-click clickwrap gating for external viewers.",
      defaultSteps: 3,
      recommendedSource: "docusign",
      stepLabels: [
        "Import NDA Templates",
        "Configure Signer Fields",
        "Activate Gate",
      ],
    },
    {
      slug: "client-onboarding-bundle",
      name: "Client Onboarding Bundle",
      description:
        "Bring checklists, SOWs, and kickoff assets from CSV or Notion into one portal.",
      defaultSteps: 4,
      recommendedSource: "notion",
      stepLabels: [
        "Connect Workspace",
        "Select Kickoff Docs",
        "Assign Permissions",
        "Launch Portal",
      ],
    },
  ] as const;

export interface OnboardingProgressRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  templateSlug: string;
  sourceSystem: string;
  currentStep: number;
  totalSteps: number;
  importedItems: number;
  status: OnboardingProgressStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface OnboardingProgressEventData {
  featureId: typeof FEATURE_ID;
  action: OnboardingEventAction;
  recordId: string;
  teamId: string;
  templateSlug: string;
  sourceSystem: string;
  currentStep: number;
  totalSteps: number;
  importedItems: number;
  status: OnboardingProgressStatus;
  version: number;
  auditChecksum: string;
  actorUserId: string;
}

export type OnboardingProgressCloudEvent =
  CloudEventEnvelope<OnboardingProgressEventData>;

export interface CreateOnboardingProgressInput {
  teamId: string;
  idempotencyKey: string;
  templateSlug: string;
  sourceSystem?: OnboardingSourceSystem;
  currentStep?: number;
  totalSteps?: number;
  importedItems?: number;
  status?: OnboardingProgressStatus;
  payloadJson?: Record<string, unknown>;
}

export interface PatchOnboardingProgressInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  action?: OnboardingPatchAction;
  currentStep?: number;
  importedItems?: number;
  status?: OnboardingProgressStatus;
  sourceSystem?: OnboardingSourceSystem;
  payloadJson?: Record<string, unknown>;
}

export interface ListOnboardingProgressInput {
  teamId: string;
  templateSlug?: string;
  status?: OnboardingProgressStatus;
  sourceSystem?: OnboardingSourceSystem;
  limit?: number;
  offset?: number;
}

export interface DeleteOnboardingProgressInput {
  id: string;
  teamId: string;
  expectedVersion?: number;
}

export interface OnboardingProgressMutationResult {
  record: OnboardingProgressRecord;
  idempotentReplay: boolean;
  event: OnboardingProgressCloudEvent;
  degraded?: boolean;
  warning?: string;
}

export interface OnboardingProgressListResult {
  items: OnboardingProgressRecord[];
  total: number;
  limit: number;
  offset: number;
  degraded: boolean;
  warning?: string;
}

export interface OnboardingProgressDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  event: OnboardingProgressCloudEvent;
}

export class OnboardingTemplatesError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      retryAfterSec?: number;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "OnboardingTemplatesError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
    this.details = options?.details;
  }
}
