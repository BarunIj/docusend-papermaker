import { NextResponse } from "next/server";

import { recordDirectorySync } from "@/telemetry/otel/r07_telemetry_error_usage_metering_hook_adapter";
import { getServerSession } from "next-auth/next";
import { z } from "zod";

import { authOptions } from "@/lib/auth/auth-options";
import { jackson, jacksonProduct } from "@/lib/jackson";
import prisma from "@/lib/prisma";
import type { CustomUser } from "@/lib/types";

const SSO_ELIGIBLE_PLANS = [
  "datarooms-premium",
  "datarooms-premium+old",
  "datarooms-unlimited",
  "datarooms-unlimited+old",
];

function isJacksonUnavailableError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("error connecting to engine") ||
    message.includes("Missing Jackson DB URL") ||
    message.includes("ENOENT: no such file or directory, open 'system'")
  );
}

type Context = { params: Promise<{ teamId: string }> };
type Team = { id: string; plan: string; ssoEnabled: boolean };
type Usage = { units: number };
type Directories = Awaited<
  ReturnType<typeof jackson>
>["directorySyncController"]["directories"];

function directoryOperation(
  verb: "GET" | "POST" | "DELETE",
  run: (req: Request, team: Team, usage: Usage) => Promise<Response>,
) {
  return async (req: Request, { params }: Context) => {
    const start = performance.now();
    const { teamId } = await params;
    const session = await getServerSession(authOptions);
    const userId = (session?.user as CustomUser | undefined)?.id;
    const access =
      userId &&
      (await prisma.userTeam.findUnique({
        where: { userId_teamId: { userId, teamId } },
        select: {
          role: true,
          status: true,
          blockedAt: true,
          team: { select: { id: true, plan: true, ssoEnabled: true } },
        },
      }));
    if (
      !access ||
      access.role !== "ADMIN" ||
      access.status !== "ACTIVE" ||
      access.blockedAt
    ) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const usage = { units: 0 };
    let status = 500;
    try {
      const response = await run(req, access.team, usage);
      status = response.status;
      return response;
    } catch (error) {
      if (verb === "GET" && isJacksonUnavailableError(error)) {
        // Keep the settings page usable, but count the outage against the SLO.
        status = 503;
        return NextResponse.json({ directories: [] });
      }
      return NextResponse.json(
        { error: "Directory sync unavailable" },
        { status: 500 },
      );
    } finally {
      recordDirectorySync(access.team.id, verb, start, status, usage.units);
    }
  };
}

async function ownsDirectory(
  directories: Directories,
  teamId: string,
  id: string,
) {
  const { data, error } = await directories.getByTenantAndProduct(
    teamId,
    jacksonProduct,
  );
  if (error) throw new Error("Directory lookup failed");
  return data?.some((directory) => directory.id === id);
}

export const GET = directoryOperation("GET", async (_req, team) => {
  if (!team.ssoEnabled || !SSO_ELIGIBLE_PLANS.includes(team.plan)) {
    return NextResponse.json({ directories: [] });
  }
  const { directorySyncController } = await jackson();
  const { data, error } =
    await directorySyncController.directories.getByTenantAndProduct(
      team.id,
      jacksonProduct,
    );
  if (error)
    return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ directories: data });
});

const identifier = z.string().trim().min(1);
const createInput = z.object({
  name: z.string().optional(),
  type: z
    .enum([
      "azure-scim-v2",
      "onelogin-scim-v2",
      "okta-scim-v2",
      "jumpcloud-scim-v2",
      "generic-scim-v2",
      "google",
    ])
    .optional(),
  currentDirectoryId: identifier.optional(),
});

export const POST = directoryOperation("POST", async (req, team, usage) => {
  if (!SSO_ELIGIBLE_PLANS.includes(team.plan)) {
    return NextResponse.json(
      { error: "SCIM Directory Sync requires a Datarooms Premium plan" },
      { status: 403 },
    );
  }
  if (!team.ssoEnabled) {
    return NextResponse.json(
      { error: "SSO is not enabled for this team" },
      { status: 403 },
    );
  }

  const parsed = createInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json(
      { error: "Invalid directory settings" },
      { status: 400 },
    );
  const { name, type, currentDirectoryId } = parsed.data;
  const {
    directorySyncController: { directories },
  } = await jackson();
  if (
    currentDirectoryId &&
    !(await ownsDirectory(directories, team.id, currentDirectoryId))
  ) {
    return NextResponse.json({ error: "Directory not found" }, { status: 404 });
  }

  const result = await directories.create({
    tenant: team.id,
    product: jacksonProduct,
    name: name || "DocuSend PaperMaker SCIM Directory",
    type: type || "azure-scim-v2",
  });
  if (result.error)
    return NextResponse.json({ error: result.error.message }, { status: 400 });
  usage.units++;
  // Creation has already committed even if removing the old directory fails.
  if (currentDirectoryId) {
    const { error } = await directories.delete(currentDirectoryId);
    if (error)
      return NextResponse.json(
        { error: "New directory created but removal failed" },
        { status: 502 },
      );
    usage.units++;
  }
  return NextResponse.json(result, { status: 201 });
});

export const DELETE = directoryOperation("DELETE", async (req, team, usage) => {
  const parsed = z
    .object({ directoryId: identifier })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "directoryId is required" },
      { status: 400 },
    );
  }
  const { directoryId } = parsed.data;
  const {
    directorySyncController: { directories },
  } = await jackson();
  if (!(await ownsDirectory(directories, team.id, directoryId))) {
    return NextResponse.json({ error: "Directory not found" }, { status: 404 });
  }
  const { error } = await directories.delete(directoryId);
  if (error)
    return NextResponse.json({ error: error.message }, { status: 400 });
  usage.units++;
  return NextResponse.json({ ok: true });
});
