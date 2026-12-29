-- CreateEnum
CREATE TYPE "PaywallProvider" AS ENUM ('STRIPE_CONNECT', 'GUMROAD', 'LEMON_SQUEEZY');

-- CreateEnum
CREATE TYPE "PaywallBillingInterval" AS ENUM ('ONE_TIME', 'MONTHLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "PaywallPurchaseStatus" AS ENUM ('PENDING', 'PAID', 'REFUNDED', 'REVOKED', 'EXPIRED');

-- CreateTable
CREATE TABLE "paywall_configs" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "provider" "PaywallProvider" NOT NULL DEFAULT 'STRIPE_CONNECT',
    "priceCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "billingInterval" "PaywallBillingInterval" NOT NULL DEFAULT 'ONE_TIME',
    "platformFeeBps" INTEGER NOT NULL DEFAULT 300,
    "stripeConnectAccountId" TEXT,
    "stripePriceId" TEXT,
    "externalProductId" TEXT,
    "headline" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "paywall_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "paywall_purchases" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "paywallConfigId" TEXT NOT NULL,
    "buyerEmail" TEXT NOT NULL,
    "provider" "PaywallProvider" NOT NULL,
    "externalCheckoutId" TEXT NOT NULL,
    "externalPaymentIntentId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "platformFeeCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" "PaywallPurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "licenseKeyHash" TEXT,
    "accessTokenHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "paywall_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "paywall_webhook_events" (
    "id" TEXT NOT NULL,
    "provider" "PaywallProvider" NOT NULL,
    "externalEventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PROCESSED',
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "paywall_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "paywall_configs_linkId_key" ON "paywall_configs"("linkId");

-- CreateIndex
CREATE INDEX "paywall_configs_teamId_idx" ON "paywall_configs"("teamId");

-- CreateIndex
CREATE INDEX "paywall_configs_teamId_enabled_idx" ON "paywall_configs"("teamId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "paywall_purchases_externalCheckoutId_key" ON "paywall_purchases"("externalCheckoutId");

-- CreateIndex
CREATE INDEX "paywall_purchases_teamId_linkId_idx" ON "paywall_purchases"("teamId", "linkId");

-- CreateIndex
CREATE INDEX "paywall_purchases_linkId_buyerEmail_status_idx" ON "paywall_purchases"("linkId", "buyerEmail", "status");

-- CreateIndex
CREATE INDEX "paywall_purchases_externalPaymentIntentId_idx" ON "paywall_purchases"("externalPaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "paywall_webhook_events_externalEventId_key" ON "paywall_webhook_events"("externalEventId");

-- CreateIndex
CREATE INDEX "paywall_webhook_events_provider_eventType_idx" ON "paywall_webhook_events"("provider", "eventType");

-- AddForeignKey
ALTER TABLE "paywall_purchases" ADD CONSTRAINT "paywall_purchases_paywallConfigId_fkey" FOREIGN KEY ("paywallConfigId") REFERENCES "paywall_configs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
