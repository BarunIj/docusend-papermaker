import { createBuyerSessionToken, verifyBuyerSessionToken } from "./crypto";
import { type DealRoomRepository } from "./prisma-repository";
import {
  DEAL_STAGE_ORDER,
  type DealPackageOption,
  DealRoomError,
  type DealRoomRecord,
  type DealRoomSessionRecord,
  type DealStage,
} from "./types";

export interface CreateDealRoomInput {
  slug: string;
  title: string;
  currency?: string;
  documensoTemplateId?: string | null;
  stripeAccountId?: string | null;
  calComBookingUrl?: string | null;
  packages: DealPackageOption[];
}

export interface AdvanceStageInput {
  slug: string;
  buyerToken?: string;
  buyerEmail?: string;
  buyerName?: string | null;
  targetStage: DealStage;
  packageId?: string;
  signatureEnvelopeId?: string;
  paymentIntentId?: string;
  paidAmountCents?: number;
  bookingId?: string;
  idempotencyKey: string;
  expectedVersion?: number;
}

function isValidHttpsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function computeDepositCents(pkg: DealPackageOption): number {
  return Math.round((pkg.priceCents * pkg.depositPercent) / 100);
}

export class DealRoomService {
  constructor(
    private readonly repo: DealRoomRepository,
    private readonly signingSecret?: string,
  ) {}

  async createDealRoom(
    teamId: string,
    input: CreateDealRoomInput,
  ): Promise<DealRoomRecord> {
    if (
      !input ||
      typeof input.slug !== "string" ||
      typeof input.title !== "string" ||
      (input.currency !== undefined && !/^[A-Za-z]{3}$/.test(input.currency))
    )
      throw new DealRoomError(
        400,
        "INVALID_ROOM",
        "Provide a slug, title and a valid currency.",
      );
    const cleanSlug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(cleanSlug)) {
      throw new DealRoomError(
        400,
        "INVALID_SLUG",
        "Deal room slug must be 3-63 lowercase alphanumeric characters or hyphens.",
      );
    }
    if (!input.title || input.title.trim().length < 2) {
      throw new DealRoomError(
        400,
        "INVALID_TITLE",
        "Deal room title is required.",
      );
    }
    if (!Array.isArray(input.packages) || input.packages.length === 0) {
      throw new DealRoomError(
        400,
        "MISSING_PACKAGES",
        "At least one pricing package is required.",
      );
    }
    const seenIds = new Set<string>();
    for (const pkg of input.packages) {
      if (
        !pkg ||
        typeof pkg.id !== "string" ||
        !pkg.id.trim() ||
        seenIds.has(pkg.id)
      ) {
        throw new DealRoomError(
          400,
          "DUPLICATE_PACKAGE_ID",
          "Each pricing package must have a unique id.",
        );
      }
      seenIds.add(pkg.id);
      if (
        !Number.isInteger(pkg.priceCents) ||
        pkg.priceCents <= 0 ||
        pkg.priceCents > 100_000_000
      ) {
        throw new DealRoomError(
          400,
          "INVALID_PACKAGE_PRICE",
          `Package "${pkg.id}" must have a positive integer priceCents.`,
        );
      }
      if (
        !Number.isInteger(pkg.depositPercent) ||
        pkg.depositPercent < 1 ||
        pkg.depositPercent > 100
      ) {
        throw new DealRoomError(
          400,
          "INVALID_DEPOSIT_PERCENT",
          `Package "${pkg.id}" depositPercent must be between 1 and 100.`,
        );
      }
    }

    if (input.calComBookingUrl && !isValidHttpsUrl(input.calComBookingUrl)) {
      throw new DealRoomError(
        400,
        "INVALID_BOOKING_URL",
        "Cal.com booking URL must use HTTPS.",
      );
    }

    const existing = await this.repo.findDealRoomBySlug(cleanSlug);
    if (existing) {
      throw new DealRoomError(
        409,
        "SLUG_CONFLICT",
        `Deal room slug "${cleanSlug}" is already in use.`,
      );
    }

    return this.repo.createDealRoom({
      teamId,
      slug: cleanSlug,
      title: input.title.trim(),
      currency: (input.currency || "USD").toUpperCase(),
      documensoTemplateId: input.documensoTemplateId ?? null,
      stripeAccountId: input.stripeAccountId ?? null,
      calComBookingUrl: input.calComBookingUrl ?? null,
      packages: input.packages,
    });
  }

  async listDealRooms(teamId: string): Promise<DealRoomRecord[]> {
    return this.repo.listDealRoomsByTeam(teamId);
  }

  async startBuyerView(
    slug: string,
    buyerEmail: string,
    buyerName?: string | null,
  ): Promise<{ session: DealRoomSessionRecord; buyerToken: string }> {
    return this.atomic((s) => s.startView(slug, buyerEmail, buyerName));
  }

  private async atomic<T>(
    operation: (service: DealRoomService) => Promise<T>,
  ): Promise<T> {
    try {
      return await (this.repo.transaction
        ? this.repo.transaction((repo) =>
            operation(new DealRoomService(repo, this.signingSecret)),
          )
        : operation(this));
    } catch (error) {
      if ((error as { code?: string })?.code === "P2002")
        throw new DealRoomError(
          409,
          "VERSION_CONFLICT",
          "This request conflicts with an existing record.",
        );
      throw error;
    }
  }
  private async startView(
    slug: string,
    buyerEmail: string,
    buyerName?: string | null,
  ) {
    const room = await this.repo.findDealRoomBySlug(slug);
    if (!room || !room.active) {
      throw new DealRoomError(
        404,
        "DEAL_ROOM_NOT_FOUND",
        "Deal room not found.",
      );
    }
    const cleanEmail = buyerEmail.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new DealRoomError(
        400,
        "INVALID_EMAIL",
        "A valid buyer email is required.",
      );
    }

    let session = await this.repo.findSession(room.id, cleanEmail);
    if (session)
      throw new DealRoomError(
        409,
        "SESSION_EXISTS",
        "Resume the existing session using its signed token.",
      );
    {
      session = await this.repo.upsertSession({
        dealRoomId: room.id,
        teamId: room.teamId,
        buyerEmail: cleanEmail,
        buyerName: buyerName ?? null,
        stage: "VIEWED",
        selectedPackageId: null,
        quotedAmountCents: null,
        signatureEnvelopeId: null,
        signedAt: null,
        paymentIntentId: null,
        paidAt: null,
        bookingId: null,
        bookedAt: null,
        version: 1,
      });
      if (!session) {
        throw new DealRoomError(
          500,
          "SESSION_CREATE_FAILED",
          "Could not initialize deal room session.",
        );
      }
      await this.repo.recordStageEvent({
        sessionId: session.id,
        teamId: room.teamId,
        fromStage: null,
        toStage: "VIEWED",
        idempotencyKey: `view:${room.id}:${cleanEmail}`,
        metadataJson: JSON.stringify({ slug }),
      });
    }

    const buyerToken = createBuyerSessionToken(
      {
        dealRoomId: room.id,
        buyerEmail: cleanEmail,
        exp: Date.now() + 24 * 60 * 60 * 1000,
      },
      this.signingSecret,
    );
    return { session, buyerToken };
  }

  async advanceStage(input: AdvanceStageInput): Promise<{
    session: DealRoomSessionRecord;
    idempotentReplay: boolean;
  }> {
    return this.atomic((s) => s.transition(input));
  }
  private async transition(input: AdvanceStageInput) {
    if (!input.idempotencyKey || !input.idempotencyKey.trim()) {
      throw new DealRoomError(
        400,
        "MISSING_IDEMPOTENCY_KEY",
        "idempotencyKey is required for deal stage transitions.",
      );
    }

    const room = await this.repo.findDealRoomBySlug(input.slug);
    if (!room || !room.active) {
      throw new DealRoomError(
        404,
        "DEAL_ROOM_NOT_FOUND",
        "Deal room not found.",
      );
    }

    if (!input.buyerToken) {
      throw new DealRoomError(
        401,
        "BUYER_TOKEN_REQUIRED",
        "A signed buyer session token is required.",
      );
    }
    const tokenPayload = verifyBuyerSessionToken(
      input.buyerToken,
      this.signingSecret,
    );
    if (tokenPayload.dealRoomId !== room.id) {
      throw new DealRoomError(
        403,
        "TOKEN_ROOM_MISMATCH",
        "Buyer token does not match this deal room.",
      );
    }

    const session = await this.repo.findSession(
      room.id,
      tokenPayload.buyerEmail,
    );
    if (!session) {
      throw new DealRoomError(
        404,
        "SESSION_NOT_FOUND",
        "Buyer session not found.",
      );
    }

    const eventKey = JSON.stringify([session.id, input.idempotencyKey]);
    const existingEvent = await this.repo.findStageEventByKey(eventKey);
    if (existingEvent) {
      if (
        existingEvent.sessionId !== session.id ||
        existingEvent.toStage !== input.targetStage ||
        (input.targetStage === "SELECTED" &&
          session.selectedPackageId !== input.packageId) ||
        (input.targetStage === "SIGNED" &&
          session.signatureEnvelopeId !== input.signatureEnvelopeId) ||
        (input.targetStage === "PAID" &&
          (session.paymentIntentId !== input.paymentIntentId ||
            session.quotedAmountCents !== input.paidAmountCents)) ||
        (input.targetStage === "BOOKED" &&
          session.bookingId !== input.bookingId)
      )
        throw new DealRoomError(
          409,
          "KEY_CONFLICT",
          "An idempotency key cannot be reused with different data.",
        );
      return { session, idempotentReplay: true };
    }

    const currentIdx = DEAL_STAGE_ORDER.indexOf(session.stage);
    const targetIdx = DEAL_STAGE_ORDER.indexOf(input.targetStage);
    if (targetIdx !== currentIdx + 1) {
      throw new DealRoomError(
        409,
        "INVALID_STAGE_TRANSITION",
        `Cannot transition deal stage from ${session.stage} directly to ${input.targetStage}.`,
      );
    }

    const next: Omit<DealRoomSessionRecord, "createdAt" | "updatedAt"> & {
      expectedVersion?: number;
    } = {
      ...session,
      expectedVersion: input.expectedVersion ?? session.version,
      stage: input.targetStage,
    };

    if (input.targetStage === "SELECTED") {
      const pkg = room.packages.find((p) => p.id === input.packageId);
      if (!pkg) {
        throw new DealRoomError(
          400,
          "INVALID_PACKAGE",
          "Selected pricing package does not exist in this deal room.",
        );
      }
      next.selectedPackageId = pkg.id;
      next.quotedAmountCents = computeDepositCents(pkg);
    } else if (input.targetStage === "SIGNED") {
      if (!input.signatureEnvelopeId || !input.signatureEnvelopeId.trim()) {
        throw new DealRoomError(
          400,
          "MISSING_SIGNATURE_ENVELOPE",
          "Documenso signatureEnvelopeId is required to mark deal as SIGNED.",
        );
      }
      next.signatureEnvelopeId = input.signatureEnvelopeId.trim();
      next.signedAt = new Date();
    } else if (input.targetStage === "PAID") {
      if (!input.paymentIntentId || !input.paymentIntentId.trim()) {
        throw new DealRoomError(
          400,
          "MISSING_PAYMENT_INTENT",
          "Stripe paymentIntentId is required to mark deal as PAID.",
        );
      }
      if (
        session.quotedAmountCents === null ||
        input.paidAmountCents !== session.quotedAmountCents
      ) {
        throw new DealRoomError(
          400,
          "PAYMENT_AMOUNT_MISMATCH",
          `Paid amount (${input.paidAmountCents ?? "none"}) does not match server-quoted deposit (${session.quotedAmountCents ?? "none"}).`,
        );
      }
      next.paymentIntentId = input.paymentIntentId.trim();
      next.paidAt = new Date();
    } else if (input.targetStage === "BOOKED") {
      if (!input.bookingId || !input.bookingId.trim()) {
        throw new DealRoomError(
          400,
          "MISSING_BOOKING_ID",
          "Cal.com bookingId is required to mark deal as BOOKED.",
        );
      }
      next.bookingId = input.bookingId.trim();
      next.bookedAt = new Date();
    }

    const updated = await this.repo.upsertSession(next);
    if (!updated) {
      throw new DealRoomError(
        409,
        "VERSION_CONFLICT",
        "Deal room session was modified concurrently; retry with the latest version.",
      );
    }

    await this.repo.recordStageEvent({
      sessionId: updated.id,
      teamId: room.teamId,
      fromStage: session.stage,
      toStage: input.targetStage,
      idempotencyKey: eventKey,
      metadataJson: JSON.stringify({
        packageId: updated.selectedPackageId,
        signatureEnvelopeId: updated.signatureEnvelopeId,
        paymentIntentId: updated.paymentIntentId,
        bookingId: updated.bookingId,
      }),
    });

    return { session: updated, idempotentReplay: false };
  }
}
