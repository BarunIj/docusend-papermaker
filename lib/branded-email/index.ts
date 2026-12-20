export {
  BRANDED_EMAIL_EVENT_SOURCE,
  BRANDED_EMAIL_EVENT_TYPE,
  BrandedEmailServiceError,
  R35_F26_FEATURE_ID,
  type BrandedEmailDeleteResult,
  type BrandedEmailDeliveryRecord,
  type BrandedEmailDirection,
  type BrandedEmailDispatchResult,
  type BrandedEmailEdgeDispatchParams,
  type BrandedEmailEdgeDispatchResponse,
  type BrandedEmailEdgeTransport,
  type BrandedEmailEventData,
  type BrandedEmailListResult,
  type BrandedEmailStatus,
  type BrandedEmailUpdateResult,
  type CreateBrandedEmailInput,
  type DeleteBrandedEmailInput,
  type ListBrandedEmailsQuery,
  type UpdateBrandedEmailStatusInput,
} from "./types";

export {
  brandedEmailDirectionSchema,
  brandedEmailStatusSchema,
  createBrandedEmailSchema,
  deleteBrandedEmailSchema,
  listBrandedEmailsQuerySchema,
  senderDomainSchema,
  updateBrandedEmailStatusSchema,
  type ParsedCreateBrandedEmailInput,
  type ParsedDeleteBrandedEmailInput,
  type ParsedListBrandedEmailsQuery,
  type ParsedUpdateBrandedEmailStatusInput,
} from "./schema";

export {
  BRANDED_EMAIL_SIGNING_ENV_VARS,
  canonicalizeJson,
  computeAuditChecksum,
  computeDkimRelaySignature,
  resolveBrandedEmailSigningSecret,
  verifyAuditChecksum,
  verifyDkimRelaySignature,
  type AuditChecksumInput,
  type DkimRelayDigestInput,
} from "./crypto";

export {
  InMemoryBrandedEmailRepository,
  PrismaBrandedEmailRepository,
  type BrandedEmailRepository,
  type CommsDeliveryLogDelegate,
  type CommsDeliveryLogPrismaClient,
  type CommsDeliveryLogRow,
  type CreateBrandedEmailRepoData,
  type UpdateBrandedEmailRepoData,
} from "./repository";

export {
  BrandedEmailService,
  getDefaultBrandedEmailService,
  type BrandedEmailServiceOptions,
} from "./service";
