import { NextApiRequest, NextApiResponse } from "next";

import { serialize } from "cookie";

import { consumeViewerOtp } from "@/lib/api/views/consume-viewer-otp";
import {
  collectFingerprintHeaders,
  createDataroomSession,
  generateSessionFingerprint,
  getDataroomSessionByLinkIdInPagesRouter,
} from "@/lib/auth/dataroom-auth";
import { sendOtpVerificationEmail } from "@/lib/emails/send-email-otp-verification";
import prisma from "@/lib/prisma";
import { ratelimit } from "@/lib/redis";
import { generateOTP } from "@/lib/utils/generate-otp";
import { getIpAddress } from "@/lib/utils/ip";

const OTP_IDENTIFIER_PREFIX = "download-otp:";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method === "GET") {
    const linkId = req.query.linkId as string;
    if (typeof linkId !== "string" || !linkId) {
      return res.status(400).json({ error: "linkId is required" });
    }

    const session = await getDataroomSessionByLinkIdInPagesRouter(req, linkId);
    if (!session) {
      return res
        .status(401)
        .json({ error: "Session required", verified: false });
    }
    return res.status(200).json({ verified: session.verified });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).end(`Method ${req.method} Not Allowed`);
  }

  const {
    linkId,
    viewId: providedViewId,
    email: rawEmail,
    code,
  } = (req.body ?? {}) as {
    linkId?: string;
    viewId?: string;
    email?: string;
    code?: string;
  };

  const email =
    typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (
    typeof linkId !== "string" ||
    !linkId ||
    !email ||
    (providedViewId !== undefined && typeof providedViewId !== "string")
  ) {
    return res.status(400).json({ error: "linkId and email are required" });
  }

  // The downloads page can resume by email. Bind the challenge and resulting
  // session to the same live room visit, including when a view ID is supplied.
  const view = await prisma.view.findFirst({
    where: {
      ...(providedViewId && { id: providedViewId }),
      linkId,
      viewType: "DATAROOM_VIEW",
      isArchived: false,
      viewerEmail: { equals: email, mode: "insensitive" },
      link: {
        isArchived: false,
        deletedAt: null,
        allowDownload: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    },
    select: {
      id: true,
      dataroomId: true,
      viewerId: true,
      link: {
        select: {
          teamId: true,
          brandId: true,
          dataroomId: true,
          dataroom: { select: { brandId: true } },
        },
      },
    },
    orderBy: { viewedAt: "desc" },
  });
  if (
    !view?.dataroomId ||
    view.link.dataroomId !== view.dataroomId ||
    !view.link.teamId
  ) {
    return res
      .status(404)
      .json({ error: "View not found or email does not match" });
  }
  const viewId = view.id;
  const identifier = `${OTP_IDENTIFIER_PREFIX}${linkId}:${viewId}:${email}`;

  if (code === undefined) {
    const { success: emailLimitSuccess } = await ratelimit(1, "30 s").limit(
      `${OTP_IDENTIFIER_PREFIX}${linkId}:${email}`,
    );
    if (!emailLimitSuccess) {
      return res.status(429).json({
        error: "Please wait 30 seconds before requesting another code.",
      });
    }

    const ipAddressValue = getIpAddress(req.headers) ?? "unknown";
    const { success: ipSuccess } = await ratelimit(10, "1 m").limit(
      `download-otp-ip:${ipAddressValue}`,
    );
    if (!ipSuccess) {
      return res.status(429).json({
        error: "Too many requests. Try again later.",
      });
    }

    await prisma.verificationToken.deleteMany({
      where: {
        identifier,
      },
    });

    const otpCode = generateOTP();
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 10);

    await prisma.verificationToken.create({
      data: {
        token: otpCode,
        identifier,
        expires: expiresAt,
      },
    });

    await sendOtpVerificationEmail(email, otpCode, true, view.link.teamId, {
      linkBrandId: view.link.brandId,
      dataroomBrandId: view.link.dataroom?.brandId,
    });

    return res.status(200).json({
      type: "email-verification",
      message: "Verification code sent to your email.",
    });
  }

  const { success: ipSuccess } = await ratelimit(10, "1 m").limit(
    `download-verify-ip:${getIpAddress(req.headers) ?? "unknown"}`,
  );
  if (!ipSuccess) {
    return res.status(429).json({ error: "Too many requests." });
  }

  if (!(await consumeViewerOtp(prisma.verificationToken, identifier, code))) {
    return res.status(401).json({
      error: "Invalid or expired code. Request a new code.",
      resetVerification: true,
    });
  }

  await prisma.view.update({
    where: { id: viewId },
    data: { verified: true },
  });

  // Rotate the cookie instead of elevating an unrelated browser session.
  const ipAddressValue = getIpAddress(req.headers) ?? "unknown";
  const pagesHeader = (name: string) => {
    const v = req.headers[name];
    return (Array.isArray(v) ? v[0] : v) ?? null;
  };
  const fingerprint = generateSessionFingerprint(
    collectFingerprintHeaders({ get: pagesHeader }),
  );
  const { token, expiresAt } = await createDataroomSession(
    view.dataroomId,
    linkId,
    viewId,
    ipAddressValue,
    true,
    view.viewerId ?? undefined,
    fingerprint,
  );
  res.setHeader(
    "Set-Cookie",
    serialize(`pm_drs_${linkId}`, token, {
      path: "/",
      maxAge: Math.floor((expiresAt - Date.now()) / 1000),
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
    }),
  );

  return res.status(200).json({
    type: "verified",
    message: "Email verified. You can receive download notifications.",
  });
}
