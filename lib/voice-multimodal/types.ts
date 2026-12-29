import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const VOICE_MULTIMODAL_FEATURE_ID = "R35-F29" as const;

export const VOICE_MULTIMODAL_EVENT_TYPE =
  "com.signet.r35.r02_multilingual_tts_r10_voice_command_mode.v1" as const;

export const VOICE_MULTIMODAL_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/voice-multimodal" as const;

export const VOICE_MULTIMODAL_TTFA_SLA_MS = 220 as const;

export const AUDIO_CODECS = ["OPUS", "PCM_16K", "AAC"] as const;
export type AudioCodec = (typeof AUDIO_CODECS)[number];

export const AUDIO_SESSION_STATUSES = [
  "ACTIVE",
  "PAUSED",
  "ENDED",
  "DEGRADED",
] as const;
export type AudioSessionStatus = (typeof AUDIO_SESSION_STATUSES)[number];

export const VOICE_COMMAND_INTENTS = [
  "NAVIGATE",
  "DICTATE",
  "SIGN",
  "SUMMARIZE",
  "SEARCH",
  "PAUSE",
  "RESUME",
  "CANCEL",
] as const;
export type VoiceCommandIntent = (typeof VOICE_COMMAND_INTENTS)[number];

export interface VadEndpointConfig {
  silenceTimeoutMs: number;
  energyThresholdDb: number;
  bargeInEnabled: boolean;
  maxUtteranceMs: number;
}

export interface VadEndpointEvaluation {
  vadEnabled: boolean;
  endpointDetected: boolean;
  silenceTimeoutMs: number;
  energyThresholdDb: number;
  bargeInEnabled: boolean;
  recommendedAction:
    | "CONTINUE"
    | "FINALIZE_UTTERANCE"
    | "BARGE_IN_INTERRUPT"
    | "MANUAL_PUSH_TO_TALK";
}

export interface TtfaSlaEvaluation {
  ttfaMs: number;
  slaThresholdMs: number;
  withinSla: boolean;
  effectiveStatus: AudioSessionStatus;
}

export interface AudioMediaSessionRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  voiceProfile: string;
  codec: AudioCodec;
  ttfaMs: number;
  vadEnabled: boolean;
  status: AudioSessionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateAudioMediaSessionInput {
  teamId: string;
  idempotencyKey: string;
  locale?: string;
  voiceProfile?: string;
  codec?: AudioCodec;
  ttfaMs?: number;
  vadEnabled?: boolean;
  status?: AudioSessionStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateAudioMediaSessionInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  locale?: string;
  voiceProfile?: string;
  codec?: AudioCodec;
  ttfaMs?: number;
  vadEnabled?: boolean;
  status?: AudioSessionStatus;
  payloadJson?: Record<string, unknown>;
  actorUserId: string;
}

export interface ListAudioMediaSessionsFilter {
  teamId: string;
  locale?: string;
  status?: AudioSessionStatus;
  limit?: number;
  offset?: number;
}

export interface VoiceMultimodalEventData {
  featureId: typeof VOICE_MULTIMODAL_FEATURE_ID;
  action: "created" | "updated" | "deleted";
  sessionId: string;
  teamId: string;
  locale: string;
  voiceProfile: string;
  codec: AudioCodec;
  ttfaMs: number;
  vadEnabled: boolean;
  status: AudioSessionStatus;
  version: number;
  withinSla: boolean;
  auditChecksum: string;
  actorUserId: string;
}

export interface VoiceMultimodalOperationResult {
  session: AudioMediaSessionRecord;
  idempotentReplay: boolean;
  sla: TtfaSlaEvaluation;
  vad: VadEndpointEvaluation;
  event: CloudEventEnvelope<VoiceMultimodalEventData>;
}

export class VoiceMultimodalServiceError extends Error {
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
    this.name = "VoiceMultimodalServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
