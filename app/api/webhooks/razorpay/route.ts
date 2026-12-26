import { NextResponse } from "next/server";

import {
  applyRefund,
  syncSubscription,
  verifySignature,
} from "@/ee/features/billing/razorpay/subscriptions";

import prisma from "@/lib/prisma";

export async function POST(req: Request) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (!verifySignature(raw, req.headers.get("x-razorpay-signature")))
    return new NextResponse(null, { status: 401 });
  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  if (event?.event === "refund.processed") {
    const id = event.payload?.refund?.entity?.payment_id;
    if (typeof id !== "string" || !/^pay_[A-Za-z0-9]+$/.test(id))
      return new NextResponse(null, { status: 400 });
    try {
      await applyRefund(id);
      return new NextResponse(null, { status: 204 });
    } catch {
      return new NextResponse(null, { status: 503 });
    }
  }
  if (
    typeof event?.event !== "string" ||
    !event.event.startsWith("subscription.")
  )
    return new NextResponse(null, { status: 204 });
  const id = event.payload?.subscription?.entity?.id;
  if (typeof id !== "string" || !/^sub_[A-Za-z0-9]+$/.test(id))
    return new NextResponse(null, { status: 400 });
  try {
    const record = await prisma.razorpaySubscription.findUnique({
      where: { subscriptionId: id },
      select: { teamId: true },
    });
    if (record) await syncSubscription(record.teamId, id);
    return new NextResponse(null, { status: 204 });
  } catch {
    // Ask the provider to retry transient failures without exposing payloads.
    return new NextResponse(null, { status: 503 });
  }
}
