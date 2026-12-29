import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const PITCH_NARRATION_FEATURE_ID = "R35-F61" as const;

export const PITCH_NARRATION_EVENT_TYPE =
  "com.signet.r35.video_audio_pitch_narration_chapter_synced_deck.v1" as const;

export const PITCH_NARRATION_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/pitch-narration-deck" as const;

export const PITCH_NARRATION_STATUSES = [
  "READY",
  "PROCESSING",
  "ARCHIVED",
  "DEGRADED",
] as const;

export type PitchNarrationDeckStatus =
  (typeof PITCH_NARRATION_STATUSES)[number];

export interface NarrationChapter {
  slideNumber: number;
  title: string;
  startSeconds: number;
  endSeconds?: number;
}

export interface PitchNarrationDeckRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  mediaStreamUrl: string;
  chaptersJson: unknown;
  watermarkedStream: boolean;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PitchNarrationDeckDTO {
  id: string;
  featureId: typeof PITCH_NARRATION_FEATURE_ID;
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  mediaStreamUrl: string;
  isHlsStream: boolean;
  chapters: NarrationChapter[];
  watermarkedStream: boolean;
  status: PitchNarrationDeckStatus;
  version: number;
  auditChecksum: string;
  payload: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ActiveSlideResolution {
  positionSeconds: number;
  chapterIndex: number;
  slideNumber: number | null;
  activeChapter: NarrationChapter | null;
}

export interface PitchNarrationDeckEventData {
  featureId: typeof PITCH_NARRATION_FEATURE_ID;
  action: "created" | "updated" | "deleted" | "degraded";
  teamId: string;
  deckId: string;
  documentId: string;
  status: PitchNarrationDeckStatus;
  version: number;
  watermarkedStream: boolean;
  chapterCount: number;
  auditChecksum: string;
}

export type PitchNarrationDeckCloudEvent =
  CloudEventEnvelope<PitchNarrationDeckEventData>;

export interface CreatePitchNarrationDeckInput {
  teamId: string;
  idempotencyKey: string;
  documentId: string;
  mediaStreamUrl: string;
  chapters: NarrationChapter[];
  watermarkedStream?: boolean;
  status?: PitchNarrationDeckStatus;
  payload?: Record<string, unknown>;
}

export interface UpdatePitchNarrationDeckInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  mediaStreamUrl?: string;
  chapters?: NarrationChapter[];
  watermarkedStream?: boolean;
  status?: PitchNarrationDeckStatus;
  payload?: Record<string, unknown>;
}

export interface DeletePitchNarrationDeckInput {
  teamId: string;
  id: string;
}

export interface CreatePitchNarrationDeckResult {
  deck: PitchNarrationDeckDTO;
  replayed: boolean;
  event: PitchNarrationDeckCloudEvent | null;
}

export interface UpdatePitchNarrationDeckResult {
  deck: PitchNarrationDeckDTO;
  event: PitchNarrationDeckCloudEvent;
}

export interface DeletePitchNarrationDeckResult {
  deleted: boolean;
  id: string;
  event: PitchNarrationDeckCloudEvent;
}

export class PitchNarrationDeckError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "PitchNarrationDeckError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
