import { NextApiResponse } from "next";
import { NextResponse } from "next/server";

import { capacityError } from "@/ee/limits/usage";

import { PapermarkApiError } from "@/lib/api/errors";

function sanitizeError(err: unknown) {
  if (!(err instanceof Error)) {
    return { name: typeof err, message: String(err) };
  }

  const anyErr = err as Error & { code?: unknown; requestId?: unknown };
  return {
    name: err.name,
    message: err.message,
    code: anyErr.code,
    requestId: anyErr.requestId ?? null,
    stack: err.stack ? err.stack.split("\n")[0] : undefined,
  };
}

export function errorhandler(err: unknown, res: NextApiResponse) {
  const limit = capacityError(err);
  if (limit) return res.status(402).json(limit);
  if (err instanceof PapermarkApiError) {
    return res
      .status(err.statusCode)
      .json({ error: err.message, code: err.code });
  }
  if (err instanceof TeamError || err instanceof DocumentError) {
    return res.status(err.statusCode).end(err.message);
  } else {
    console.error("[errorhandler] unhandled error", sanitizeError(err));
    return res.status(500).json({
      message: "Internal Server Error",
    });
  }
}

/**
 * {@link errorhandler} for App Router route handlers, which return a response
 * rather than write to one.
 */
export function errorResponse(err: unknown) {
  const limit = capacityError(err);
  if (limit) return NextResponse.json(limit, { status: 402 });
  if (err instanceof PapermarkApiError) {
    return NextResponse.json(
      { error: err.message, code: err.code },
      { status: err.statusCode },
    );
  }
  if (err instanceof TeamError || err instanceof DocumentError) {
    return new NextResponse(err.message, { status: err.statusCode });
  }

  console.error("[errorhandler] unhandled error", sanitizeError(err));
  return NextResponse.json(
    { message: "Internal Server Error" },
    { status: 500 },
  );
}

export class TeamError extends Error {
  statusCode = 400;
  constructor(public message: string) {
    super(message);
  }
}

export class DocumentError extends Error {
  statusCode = 400;
  constructor(public message: string) {
    super(message);
  }
}
