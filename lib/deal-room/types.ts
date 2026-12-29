export type DealStage = "VIEWED" | "SELECTED" | "SIGNED" | "PAID" | "BOOKED";

export const DEAL_STAGE_ORDER: readonly DealStage[] = [
  "VIEWED",
  "SELECTED",
  "SIGNED",
  "PAID",
  "BOOKED",
];

export interface DealPackageOption {
  id: string;
  name: string;
  description: string;
  priceCents: number;
  depositPercent: number;
  deliverables: string[];
}

export interface DealRoomRecord {
  id: string;
  teamId: string;
  slug: string;
  title: string;
  currency: string;
  documensoTemplateId: string | null;
  stripeAccountId: string | null;
  calComBookingUrl: string | null;
  packages: DealPackageOption[];
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DealRoomSessionRecord {
  id: string;
  dealRoomId: string;
  teamId: string;
  buyerEmail: string;
  buyerName: string | null;
  stage: DealStage;
  selectedPackageId: string | null;
  quotedAmountCents: number | null;
  signatureEnvelopeId: string | null;
  signedAt: Date | null;
  paymentIntentId: string | null;
  paidAt: Date | null;
  bookingId: string | null;
  bookedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DealRoomStageEventRecord {
  id: string;
  sessionId: string;
  teamId: string;
  fromStage: DealStage | null;
  toStage: DealStage;
  idempotencyKey: string;
  metadataJson: string;
  createdAt: Date;
}

export class DealRoomError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;

  constructor(httpStatus: number, code: string, message: string) {
    super(message);
    this.name = "DealRoomError";
    this.httpStatus = httpStatus;
    this.code = code;
  }
}
