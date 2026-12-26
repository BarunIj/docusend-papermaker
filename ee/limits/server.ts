import { z } from "zod";

import prisma from "@/lib/prisma";

import {
  BUSINESS_PLAN_LIMITS,
  DATAROOMS_PLAN_LIMITS,
  DATAROOMS_PLUS_PLAN_LIMITS,
  DATAROOMS_PREMIUM_PLAN_LIMITS,
  DATAROOMS_UNLIMITED_PLAN_LIMITS,
  FREE_PLAN_LIMITS,
  PRO_PLAN_LIMITS,
  TFileSizeLimits,
  TPlanLimits,
} from "./constants";

const isTrialPlan = (plan: string) => plan.includes("drtrial");

// Function to get the base plan from a plan string
const getBasePlan = (plan: string) => plan.split("+")[0];

const planLimitsMap: Record<string, TPlanLimits> = {
  free: FREE_PLAN_LIMITS,
  pro: PRO_PLAN_LIMITS,
  business: BUSINESS_PLAN_LIMITS,
  agency: BUSINESS_PLAN_LIMITS,
  datarooms: DATAROOMS_PLAN_LIMITS,
  "datarooms-plus": DATAROOMS_PLUS_PLAN_LIMITS,
  "datarooms-premium": DATAROOMS_PREMIUM_PLAN_LIMITS,
  "datarooms-unlimited": DATAROOMS_UNLIMITED_PLAN_LIMITS,
};

const optionalNumericLimitSchema = z
  .preprocess(
    (value) =>
      value === null
        ? Infinity
        : typeof value === "string" && /^[0-9]{1,15}$/.test(value)
          ? Number(value)
          : value,
    z
      .number()
      .nonnegative()
      .refine((n) => n === Infinity || Number.isSafeInteger(n)),
  )
  .optional();

const normalizeFileSizeLimit = (value: number | null | undefined) =>
  value === null ? Infinity : value;

const normalizeFileSizeLimits = (fileSizeLimits?: TFileSizeLimits) => {
  if (!fileSizeLimits) {
    return undefined;
  }

  return {
    video: normalizeFileSizeLimit(fileSizeLimits.video),
    document: normalizeFileSizeLimit(fileSizeLimits.document),
    image: normalizeFileSizeLimit(fileSizeLimits.image),
    excel: normalizeFileSizeLimit(fileSizeLimits.excel),
    maxFiles: normalizeFileSizeLimit(fileSizeLimits.maxFiles),
    maxPages: normalizeFileSizeLimit(fileSizeLimits.maxPages),
  };
};

export const configSchema = z.object({
  datarooms: optionalNumericLimitSchema,
  links: optionalNumericLimitSchema,
  documents: optionalNumericLimitSchema,
  users: optionalNumericLimitSchema,
  domains: optionalNumericLimitSchema,
  customDomainOnPro: z.boolean().optional(),
  customDomainInDataroom: z.boolean().optional(),
  advancedLinkControlsOnPro: z.boolean().nullish(),
  watermarkOnBusiness: z.boolean().nullish(),
  agreementOnBusiness: z.boolean().nullish(),
  conversationsInDataroom: z.boolean().nullish(),
  linkCustomFields: z.number().nullish(),
  fileSizeLimits: z
    .object({
      video: optionalNumericLimitSchema, // in MB
      document: optionalNumericLimitSchema, // in MB
      image: optionalNumericLimitSchema, // in MB
      excel: optionalNumericLimitSchema, // in MB
      maxFiles: optionalNumericLimitSchema, // in amount of files
      maxPages: optionalNumericLimitSchema, // in amount of pages
    })
    .optional(),
});

export async function getLimits({
  teamId,
  userId,
}: {
  teamId: string;
  userId: string;
}) {
  const team = await prisma.team.findUnique({
    where: {
      id: teamId,
      users: {
        some: {
          userId: userId,
        },
      },
    },
    select: {
      plan: true,
      limits: true,
      _count: {
        select: {
          documents: true,
          links: { where: { deletedAt: null } },
          datarooms: true,
          domains: true,
          users: true,
          invitations: { where: { expires: { gt: new Date() } } },
        },
      },
    },
  });

  if (!team) {
    throw new Error("Team not found");
  }

  const { documents, links, datarooms, domains, users, invitations } =
    team._count;
  return {
    ...resolvePlanLimits(team.plan, team.limits),
    usage: { documents, links, datarooms, domains, users: users + invitations },
  };
}

// Missing values inherit the plan. Explicit zero blocks creation and null
// represents unlimited capacity, serialized as null on the wire.
export function resolvePlanLimits(plan: string, overrides: unknown) {
  const defaults = planLimitsMap[getBasePlan(plan)] ?? FREE_PLAN_LIMITS;
  const parsed = configSchema.safeParse(overrides);
  const custom = parsed.success ? parsed.data : {};
  const resolved = { ...defaults, ...custom };
  const trial =
    isTrialPlan(plan) && ["free", "pro"].includes(getBasePlan(plan));
  const rooms = resolved.datarooms ?? Infinity;
  const files = {
    ...normalizeFileSizeLimits(defaults.fileSizeLimits),
    ...custom.fileSizeLimits,
  };
  return {
    ...resolved,
    links: resolved.links ?? Infinity,
    documents: resolved.documents ?? Infinity,
    users: trial
      ? Math.max(resolved.users ?? Infinity, 3)
      : (resolved.users ?? Infinity),
    domains: resolved.domains ?? Infinity,
    datarooms: trial ? Math.max(rooms, 1) : rooms,
    ...(Object.keys(files).length ? { fileSizeLimits: files } : {}),
  };
}
