export {
  DealSignalBusError,
  type CreateSubscriptionInput,
  type DeadLetterEntry,
  type DealSignalBusServiceErrorShape,
  type DealSignalPayload,
  type DealSignalSubscriptionRecord,
  type DealSignalUsageEventRecord,
  type DeleteSubscriptionInput,
  type DispatchSignalInput,
  type DispatchSignalResult,
  type SignalFilterConfig,
  type SignedWebhookEnvelope,
  type SubscriptionStatus,
  type UpdateSubscriptionInput,
  type WorkflowBusTarget,
} from "./types";

export {
  DEAL_SIGNAL_SECRET_ENV_VARS,
  buildSigningMessage,
  canonicalizeJson,
  computeRetryBackoffMs,
  computeUsageEventHash,
  generateId,
  hmacSha256Hex,
  resolveDealSignalSigningSecret,
  sha256Hex,
  signWebhookPayload,
  validateWebhookTargetUrl,
  verifyWebhookSignature,
} from "./crypto";

export {
  InMemoryDealSignalBusRepository,
  PrismaDealSignalBusRepository,
  type CreateSubscriptionData,
  type CreateUsageEventData,
  type DealSignalBusRepository,
  type UpdateSubscriptionData,
} from "./repository";

export {
  DealSignalBusService,
  type DealSignalBusServiceOptions,
} from "./service";
