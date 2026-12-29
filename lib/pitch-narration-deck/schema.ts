import { z } from "zod";

import { PITCH_NARRATION_STATUSES } from "./types";

export const pitchNarrationStatusSchema = z.enum(PITCH_NARRATION_STATUSES);

export const mediaStreamUrlSchema = z
  .string()
  .trim()
  .min(1, "mediaStreamUrl is required.")
  .max(2048, "mediaStreamUrl must be at most 2048 characters.")
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
      return false;
    }
  }, "mediaStreamUrl must be a valid http or https URL.");

export const narrationChapterSchema = z
  .object({
    slideNumber: z
      .number()
      .int("slideNumber must be an integer.")
      .positive("slideNumber must be >= 1."),
    title: z
      .string()
      .trim()
      .min(1, "Chapter title is required.")
      .max(200, "Chapter title must be at most 200 characters."),
    startSeconds: z
      .number()
      .finite("startSeconds must be finite.")
      .nonnegative("startSeconds must be >= 0."),
    endSeconds: z
      .number()
      .finite("endSeconds must be finite.")
      .nonnegative("endSeconds must be >= 0.")
      .optional(),
  })
  .refine(
    (chapter) =>
      chapter.endSeconds === undefined ||
      chapter.endSeconds > chapter.startSeconds,
    {
      message: "endSeconds must be strictly greater than startSeconds.",
      path: ["endSeconds"],
    },
  );

export const chaptersArraySchema = z
  .array(narrationChapterSchema)
  .min(1, "At least one narration chapter is required.")
  .max(200, "A deck may have at most 200 chapters.")
  .superRefine((chapters, ctx) => {
    for (let i = 1; i < chapters.length; i += 1) {
      const prev = chapters[i - 1];
      const curr = chapters[i];
      if (curr.startSeconds <= prev.startSeconds) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, "startSeconds"],
          message:
            "Chapter startSeconds must be strictly monotonically increasing.",
        });
      }
      if (
        prev.endSeconds !== undefined &&
        curr.startSeconds < prev.endSeconds
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, "startSeconds"],
          message: "Chapter startSeconds cannot overlap previous endSeconds.",
        });
      }
    }
  });

export const createPitchNarrationDeckSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  idempotencyKey: z
    .string()
    .trim()
    .min(1, "idempotencyKey is required.")
    .max(255),
  documentId: z.string().trim().min(1, "documentId is required.").max(255),
  mediaStreamUrl: mediaStreamUrlSchema,
  chapters: chaptersArraySchema,
  watermarkedStream: z.boolean().optional().default(true),
  status: pitchNarrationStatusSchema.optional().default("READY"),
  payload: z.record(z.unknown()).optional().default({}),
});

export const updatePitchNarrationDeckSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    id: z.string().trim().min(1, "id is required.").max(128),
    expectedVersion: z
      .number()
      .int("expectedVersion must be an integer.")
      .positive("expectedVersion must be >= 1."),
    mediaStreamUrl: mediaStreamUrlSchema.optional(),
    chapters: chaptersArraySchema.optional(),
    watermarkedStream: z.boolean().optional(),
    status: pitchNarrationStatusSchema.optional(),
    payload: z.record(z.unknown()).optional(),
  })
  .refine(
    (data) =>
      data.mediaStreamUrl !== undefined ||
      data.chapters !== undefined ||
      data.watermarkedStream !== undefined ||
      data.status !== undefined ||
      data.payload !== undefined,
    {
      message: "At least one updatable field must be provided.",
    },
  );

export const deletePitchNarrationDeckSchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  id: z.string().trim().min(1, "id is required.").max(128),
});

export const listPitchNarrationDeckQuerySchema = z.object({
  teamId: z.string().trim().min(1, "teamId is required.").max(128),
  documentId: z.string().trim().min(1).max(255).optional(),
  id: z.string().trim().min(1).max(128).optional(),
  positionSeconds: z
    .string()
    .trim()
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined || raw === "") return undefined;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "positionSeconds must be a non-negative number.",
        });
        return z.NEVER;
      }
      return num;
    }),
});
