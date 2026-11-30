import { z } from "zod";

export const DEFAULT_PIPELINE_STAGES = [
  "New",
  "Contacted",
  "Engaged",
  "Follow-up Required",
  "Meeting Scheduled",
  "Due Diligence",
  "Decision Pending",
  "Closed",
];

const id = z.string().min(1).max(100);
const date = z.string().datetime({ offset: true }).nullable();
const text = z.string().trim().min(1);
const automationShape = z
  .object({
    enabled: z.boolean().default(false),
    triggers: z
      .array(
        z.enum([
          "first_visit",
          "repeat_visit",
          "score_threshold",
          "extended_reading",
          "completed_review",
          "renewed_activity",
          "follow_up_due",
        ]),
      )
      .max(7)
      .default([]),
    actions: z
      .array(
        z.enum([
          "notification",
          "follow_up",
          "email_draft",
          "email_notification",
          "authorized_webhook",
        ]),
      )
      .max(5)
      .default(["notification"]),
    externalActionsApproved: z.boolean().optional(),
    webhookId: id.optional(),
    scoreThreshold: z.number().min(1).max(100).default(70),
    readingSeconds: z.number().min(30).max(86400).default(300),
    inactivityDays: z.number().int().min(1).max(365).default(14),
    maxNotificationsPerDay: z.number().int().min(1).max(100).default(20),
  })
  .strict();

export const automationSchema = automationShape.superRefine(
  (automation, context) => {
    if (!automation.enabled) return;
    if (
      automation.actions.some(
        (action) =>
          action === "email_notification" || action === "authorized_webhook",
      ) &&
      !automation.externalActionsApproved
    ) {
      context.addIssue({
        code: "custom",
        path: ["externalActionsApproved"],
        message: "Approve the selected external actions.",
      });
    }
    if (
      automation.actions.includes("authorized_webhook") &&
      !automation.webhookId
    ) {
      context.addIssue({
        code: "custom",
        path: ["webhookId"],
        message: "Select an authorized workspace webhook.",
      });
    }
  },
);

export const dealSettingsSchema = z
  .object({
    halfLifeDays: z.number().min(1).max(365).optional(),
    importantPages: z
      .record(z.array(z.number().int().min(1)).max(100))
      .optional(),
    automation: automationSchema.optional(),
    reports: z
      .object({
        cadence: z.enum(["disabled", "daily", "weekly"]),
        enabled: z.boolean(),
      })
      .strict()
      .optional(),
    externalAIEnabled: z.boolean().optional(),
    reportFrequency: z.enum(["manual", "daily", "weekly"]).optional(),
    followUpThreshold: z.number().min(0).max(100).optional(),
  })
  .strict();

// URL authorization is written only by the server after a manager chooses a workspace webhook.
export const storedDealSettingsSchema = dealSettingsSchema.extend({
  webhookAuthorizationHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});

export const dealActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("refresh") }).strict(),
  z
    .object({
      action: z.literal("createDeal"),
      title: text.max(150),
      description: z.string().max(5000).optional(),
      dataroomId: id.nullable().optional(),
      investorIds: z.array(id).max(100).default([]),
    })
    .strict(),
  z
    .object({
      action: z.literal("updateDeal"),
      dealId: id,
      title: text.max(150).optional(),
      stage: text.max(80).optional(),
      description: z.string().max(5000).nullable().optional(),
      investorIds: z.array(id).max(100).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("updateInvestor"),
      investorId: id,
      stage: text.max(80).optional(),
      tags: z.array(text.max(40)).max(20).optional(),
      assigneeId: id.nullable().optional(),
      followUpAt: date.optional(),
      displayName: text.max(150).nullable().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("addNote"),
      investorId: id,
      body: text.max(10000),
    })
    .strict(),
  z
    .object({
      action: z.literal("createFollowUp"),
      investorId: id.optional(),
      dealId: id.optional(),
      title: text.max(250),
      dueAt: date.optional(),
      assigneeId: id.nullable().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("updateFollowUp"),
      taskId: id,
      completed: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal("updateSettings"),
      weights: z.record(z.number().min(0).max(100)).optional(),
      stages: z
        .array(text.max(80))
        .min(1)
        .max(30)
        .refine((v) => new Set(v).size === v.length, "Stages must be unique")
        .optional(),
      settings: dealSettingsSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("generateReport"),
      investorId: id.optional(),
      period: z.enum(["daily", "weekly"]).default("weekly"),
      format: z.enum(["json", "csv"]).default("json"),
    })
    .strict(),
  z
    .object({ action: z.literal("markNotificationRead"), notificationId: id })
    .strict(),
]);

export type DealAction = z.infer<typeof dealActionSchema>;

/** Authorization facts remain pure so denial cases can be exercised without auth providers. */
export function mayConfigureIntelligence(role: string) {
  return role === "ADMIN" || role === "MANAGER";
}

export function csvCell(value: unknown): string {
  let safe = value === null || value === undefined ? "" : String(value);
  // Spreadsheet software evaluates formula prefixes even when cells are quoted.
  if (/^[\s]*[=+\-@]/.test(safe)) safe = `'${safe}`;
  return `"${safe.replace(/"/g, '""')}"`;
}
