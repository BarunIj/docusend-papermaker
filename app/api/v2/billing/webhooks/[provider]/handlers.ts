import { razorpayEnabled } from "@/ee/features/billing/razorpay/subscriptions";

import { UsageMeteringService } from "@/lib/usage-metering/service";
import {
  BillingProvider,
  UsageMeteringError,
  normalizeBillingProvider,
} from "@/lib/usage-metering/types";

export interface BillingWebhookHandlerDeps {
  service?: UsageMeteringService;
  getWebhookSecret?: (provider: BillingProvider) => string | undefined;
}

function defaultGetWebhookSecret(
  provider: BillingProvider,
): string | undefined {
  switch (provider) {
    case "RAZORPAY":
      return process.env.RAZORPAY_WEBHOOK_SECRET;
    case "LEMON_SQUEEZY":
      return process.env.LEMON_SQUEEZY_WEBHOOK_SECRET;
    case "PADDLE":
      return process.env.PADDLE_WEBHOOK_SECRET;
  }
}

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function handleBillingWebhook(
  request: Request,
  rawProvider: string,
  deps?: BillingWebhookHandlerDeps,
): Promise<Response> {
  try {
    const provider = normalizeBillingProvider(rawProvider);
    if (!provider) {
      return jsonResponse(
        {
          error: {
            code: "UNSUPPORTED_BILLING_PROVIDER",
            message: `Unsupported billing provider: ${rawProvider}`,
          },
        },
        400,
      );
    }

    // A managed subscription has one authority. Only the workspace receiver
    // can inspect the current provider record and reconcile refunds.
    if (provider === "RAZORPAY" && razorpayEnabled())
      return jsonResponse(
        {
          error: {
            code: "USE_WORKSPACE_RECEIVER",
            message: "Use the configured workspace webhook.",
          },
        },
        409,
      );
    const rawBody = await request.text();
    const resolveSecret = deps?.getWebhookSecret ?? defaultGetWebhookSecret;
    const secret = resolveSecret(provider) ?? "";

    const service = deps?.service ?? new UsageMeteringService();
    const result = await service.processBillingWebhook(
      provider,
      rawBody,
      request.headers,
      secret,
    );

    return jsonResponse(
      {
        received: true,
        ...result,
      },
      200,
    );
  } catch (error: unknown) {
    if (error instanceof UsageMeteringError) {
      return jsonResponse(
        {
          error: {
            code: error.code,
            message: error.message,
            details: error.details,
          },
        },
        error.httpStatus,
      );
    }

    return jsonResponse(
      {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to process billing webhook.",
        },
      },
      500,
    );
  }
}
