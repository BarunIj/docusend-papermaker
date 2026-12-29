-- CreateTable
CREATE TABLE IF NOT EXISTS "AgencyPortalConfig" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "agencyName" TEXT NOT NULL,
    "customDomain" TEXT,
    "domainVerified" BOOLEAN NOT NULL DEFAULT false,
    "verificationToken" TEXT NOT NULL,
    "hidePoweredBy" BOOLEAN NOT NULL DEFAULT false,
    "logoUrl" TEXT,
    "primaryColor" TEXT NOT NULL DEFAULT '#111827',
    "customSenderDomain" TEXT,
    "senderVerified" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgencyPortalConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AgencyClientWorkspace" (
    "id" TEXT NOT NULL,
    "agencyTeamId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "brandColor" TEXT,
    "customLogoUrl" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgencyClientWorkspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmConnection" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "encryptedAccessToken" TEXT NOT NULL,
    "encryptedRefreshToken" TEXT,
    "scopes" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "fieldMappingJson" TEXT NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmWebhookEndpoint" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "targetUrl" TEXT NOT NULL,
    "signingSecretEnc" TEXT NOT NULL,
    "eventsJson" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmWebhookEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CrmDeliveryAttempt" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "endpointId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "httpStatus" INTEGER,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmDeliveryAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "TeamPlanQuota" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "planTier" TEXT NOT NULL DEFAULT 'FREE',
    "billingProvider" TEXT,
    "externalSubId" TEXT,
    "linksUsed" INTEGER NOT NULL DEFAULT 0,
    "documentsUsed" INTEGER NOT NULL DEFAULT 0,
    "dataroomsUsed" INTEGER NOT NULL DEFAULT 0,
    "aiCreditsUsed" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TeamPlanQuota_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "UsageMeterEvent" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "metric" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageMeterEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "BillingWebhookReceipt" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "externalEventId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "planTierApplied" TEXT,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingWebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "agency_portal_cfg_team_id_uq" ON "AgencyPortalConfig"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "agency_portal_cfg_domain_uq" ON "AgencyPortalConfig"("customDomain");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "agency_portal_cfg_dom_ver_idx" ON "AgencyPortalConfig"("customDomain", "domainVerified");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "agency_ws_team_active_idx" ON "AgencyClientWorkspace"("agencyTeamId", "active");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "agency_ws_team_slug_uq" ON "AgencyClientWorkspace"("agencyTeamId", "slug");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "crm_conn_team_idx" ON "CrmConnection"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "crm_conn_team_prov_uq" ON "CrmConnection"("teamId", "provider");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "crm_wh_team_idx" ON "CrmWebhookEndpoint"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "CrmDeliveryAttempt_idempotencyKey_key" ON "CrmDeliveryAttempt"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "crm_deliv_team_evt_idx" ON "CrmDeliveryAttempt"("teamId", "eventType");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "crm_deliv_endpoint_idx" ON "CrmDeliveryAttempt"("endpointId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "TeamPlanQuota_teamId_key" ON "TeamPlanQuota"("teamId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UsageMeterEvent_idempotencyKey_key" ON "UsageMeterEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "usage_evt_team_metric_idx" ON "UsageMeterEvent"("teamId", "metric");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "BillingWebhookReceipt_externalEventId_key" ON "BillingWebhookReceipt"("externalEventId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "billing_rcpt_team_prov_idx" ON "BillingWebhookReceipt"("teamId", "provider");
