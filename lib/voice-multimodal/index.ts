export {
  VOICE_MULTIMODAL_FEATURE_ID,
  VOICE_MULTIMODAL_EVENT_TYPE,
  VOICE_MULTIMODAL_EVENT_SOURCE,
  VOICE_MULTIMODAL_TTFA_SLA_MS,
  AUDIO_CODECS,
  AUDIO_SESSION_STATUSES,
  VOICE_COMMAND_INTENTS,
  VoiceMultimodalServiceError,
  type AudioCodec,
  type AudioSessionStatus,
  type VoiceCommandIntent,
  type VadEndpointConfig,
  type VadEndpointEvaluation,
  type TtfaSlaEvaluation,
  type AudioMediaSessionRecord,
  type CreateAudioMediaSessionInput,
  type UpdateAudioMediaSessionInput,
  type ListAudioMediaSessionsFilter,
  type VoiceMultimodalEventData,
  type VoiceMultimodalOperationResult,
} from "./types";

export {
  audioCodecSchema,
  audioSessionStatusSchema,
  localeSchema,
  vadConfigSchema,
  createAudioMediaSessionSchema,
  updateAudioMediaSessionSchema,
  listAudioMediaSessionsQuerySchema,
  deleteAudioMediaSessionSchema,
  type CreateAudioMediaSessionSchemaInput,
  type UpdateAudioMediaSessionSchemaInput,
  type ListAudioMediaSessionsQueryInput,
  type DeleteAudioMediaSessionSchemaInput,
} from "./schema";

export {
  VOICE_MULTIMODAL_SECRET_ENV_VARS,
  resolveVoiceMultimodalSigningSecret,
  canonicalizeAuditPayload,
  computeSessionAuditChecksum,
  verifySessionAuditChecksum,
  type AuditChecksumPayload,
} from "./crypto";

export {
  PrismaVoiceMultimodalRepository,
  InMemoryVoiceMultimodalRepository,
  type VoiceMultimodalRepository,
  type CreateAudioMediaSessionPersistenceData,
  type UpdateAudioMediaSessionOptimisticParams,
  type PrismaAudioMediaSessionDelegate,
  type PrismaClientLike,
} from "./repository";

export {
  VoiceMultimodalService,
  evaluateTtfaSla,
  evaluateVadEndpointing,
  type VoiceMultimodalServiceOptions,
} from "./service";
