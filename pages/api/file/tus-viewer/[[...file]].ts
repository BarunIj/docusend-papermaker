import type { NextApiRequest, NextApiResponse } from "next";

import {
  getAssignedUploadTask,
  resolveRequestListViewer,
} from "@/ee/features/request-lists/lib/viewer-access";
import { MultiRegionS3Store } from "@/ee/features/storage/s3-store";
import { CopyObjectCommand } from "@aws-sdk/client-s3";
import { Server } from "@tus/server";
import path from "node:path";

import { verifyDataroomSessionInPagesRouter } from "@/lib/auth/dataroom-auth";
import { getTeamS3ClientAndConfig } from "@/lib/files/aws-client";
import { RedisLocker } from "@/lib/files/tus-redis-locker";
import { newId } from "@/lib/id-helper";
import prisma from "@/lib/prisma";
import { lockerRedisClient } from "@/lib/redis";
import { buildContentDisposition, safeSlugify } from "@/lib/utils";
import { log } from "@/lib/utils";

export const config = {
  maxDuration: 60,
  api: {
    bodyParser: false,
  },
};

const locker = new RedisLocker({
  redisClient: lockerRedisClient,
});

/**
 * Validates a viewer upload and resolves the team the file belongs to.
 *
 * Shared by `namingFunction` and `onUploadCreate` so the same authorization is
 * enforced when the transfer starts and when the upload record is created.
 *
 * Request List task uploads are gated by task assignment rather than the link's
 * generic `enableUpload` toggle — mirroring `/api/links/[id]/upload` — so a file
 * required by an assigned UPLOAD task can be sent even when the link/group does
 * not otherwise allow visitor uploads. Throws when the upload is not permitted.
 */
async function resolveViewerUploadTeamId(
  req: NextApiRequest,
  metadata: {
    teamId: string;
    viewerId: string;
    linkId: string;
    dataroomId: string;
    taskId?: string;
  },
): Promise<string> {
  const { teamId, viewerId, linkId, dataroomId, taskId } = metadata;

  if (teamId !== "visitor-upload") {
    throw new Error("Unauthorized to access this team");
  }

  const session = await verifyDataroomSessionInPagesRouter(
    req,
    linkId,
    dataroomId,
  );
  if (!session?.viewerId || session.viewerId !== viewerId)
    throw new Error("Unauthorized");

  if (taskId) {
    if (taskId.length > 128) throw new Error("Upload not allowed");
    const viewer = await resolveRequestListViewer(session);
    if (!viewer || !(await getAssignedUploadTask(viewer, taskId)))
      throw new Error("Upload not allowed");
    return viewer.teamId;
  }

  const link = await prisma.link.findFirst({
    where: {
      id: linkId,
      dataroomId: dataroomId || null,
      isArchived: false,
      deletedAt: null,
      dataroom: { isFrozen: false },
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: { teamId: true, enableUpload: true },
  });

  if (!link?.teamId || !link.enableUpload) {
    throw new Error("Upload not allowed");
  }

  const viewer = await prisma.viewer.findUnique({
    where: {
      id: viewerId,
      views: { some: { id: session.viewId, linkId, dataroomId } },
    },
    select: {
      teamId: true,
    },
  });

  if (!viewer || viewer.teamId !== link.teamId) {
    throw new Error("Unauthorized to access this team");
  }

  return link.teamId;
}

let datastore: MultiRegionS3Store;
function getDatastore() {
  return datastore ?? (datastore = new MultiRegionS3Store());
}

function createTusServer() {
  return new Server({
    // `path` needs to match the route declared by the next file router
    path: "/api/file/tus-viewer",
    maxSize: 1024 * 1024 * 1024 * 2, // 2 GiB
    respectForwardedHeaders: true,
    locker,
    datastore: getDatastore(),
    async namingFunction(req, metadata) {
      // Extract viewer data from metadata
      const { teamId, fileName, viewerId, linkId, dataroomId, taskId } =
        metadata as {
          teamId: string;
          fileName: string;
          viewerId: string;
          linkId: string;
          dataroomId: string;
          taskId?: string;
        };

      // Validate the viewer exists and has permission
      let teamIdToUse: string;
      try {
        teamIdToUse = await resolveViewerUploadTeamId(req as NextApiRequest, {
          teamId,
          viewerId,
          linkId,
          dataroomId,
          taskId,
        });
      } catch (error) {
        console.error("Error validating viewer:", error);
        throw new Error("Unauthorized");
      }

      const docId = newId("doc");
      const { name, ext } = path.parse(fileName);
      const newName = `${teamIdToUse}/${docId}/${safeSlugify(name)}${ext}`;
      return newName;
    },
    generateUrl(req, { proto, host, path, id }) {
      // Encode the ID to be URL safe
      id = Buffer.from(id, "utf-8").toString("base64url");
      return `${proto}://${host}${path}/${id}`;
    },
    getFileIdFromRequest(req) {
      // Extract the ID from the URL
      const id = (req.url as string).split("/api/file/tus-viewer/")[1];
      return Buffer.from(id, "base64url").toString("utf-8");
    },
    onResponseError(req, res, err) {
      log({
        message: "Error uploading a file via viewer. Error: \n\n" + err,
        type: "error",
      });
      return { status_code: 500, body: "Internal Server Error" };
    },
    async onUploadCreate(req, res, upload) {
      // Extract viewer data from metadata
      const { teamId, viewerId, linkId, dataroomId, taskId } =
        upload.metadata as {
          teamId: string;
          fileName: string;
          viewerId: string;
          dataroomId: string;
          linkId: string;
          taskId?: string;
        };

      // Validate the viewer exists and has permission
      try {
        await resolveViewerUploadTeamId(req as NextApiRequest, {
          teamId,
          viewerId,
          linkId,
          dataroomId,
          taskId,
        });

        return res;
      } catch (error) {
        console.error("Error validating viewer:", error);
        throw new Error("Unauthorized");
      }
    },
    async onUploadFinish(req, res, upload) {
      try {
        const metadata = upload.metadata || {};
        const contentType = metadata.contentType || "application/octet-stream";
        const { name, ext } = path.parse(metadata.fileName!);
        const originalFileName = `${name}${ext}`;
        const contentDisposition = buildContentDisposition(
          originalFileName,
          `${safeSlugify(name)}${ext}`,
        );

        // The Key (object path) where the file was uploaded
        const objectKey = upload.id;

        // Extract teamId from the object key (format: teamId/docId/filename)
        const teamId = objectKey.split("/")[0];
        if (!teamId) {
          throw { status_code: 500, body: "Invalid object key format" };
        }

        // Get team-specific S3 client and config
        const { client, config } = await getTeamS3ClientAndConfig(teamId);

        // Copy the object onto itself, replacing the metadata
        const params = {
          Bucket: config.bucket,
          CopySource: `${config.bucket}/${objectKey}`,
          Key: objectKey,
          ContentType: contentType,
          ContentDisposition: contentDisposition,
          MetadataDirective: "REPLACE" as const,
          ...(metadata.taskId &&
          metadata.viewerId &&
          metadata.linkId &&
          metadata.dataroomId
            ? {
                Metadata: {
                  "task-id": metadata.taskId,
                  "viewer-id": metadata.viewerId,
                  "link-id": metadata.linkId,
                  "dataroom-id": metadata.dataroomId,
                },
              }
            : {}),
        };

        const copyCommand = new CopyObjectCommand(params);
        await client.send(copyCommand);

        return res;
      } catch (error) {
        throw { status_code: 500, body: "Error updating metadata" };
      }
    },
    async onIncomingRequest(req, res, uploadId) {
      // Check if this is a new upload or continuation
      if (req.method === "POST" && !uploadId) {
        // For new uploads, we need to parse the Upload-Metadata header to get linkId and dataroomId
        const metadataHeader = req.headers["upload-metadata"];

        if (!metadataHeader) {
          throw { status_code: 403, body: "Missing upload metadata" };
        }

        // Parse TUS metadata (format: key base64value,key2 base64value2)
        const metadata: Record<string, string> = {};
        const headerString = Array.isArray(metadataHeader)
          ? metadataHeader[0]
          : metadataHeader;
        headerString.split(",").forEach((item: string) => {
          const [key, value] = item.trim().split(" ");
          if (key && value) {
            metadata[key] = Buffer.from(value, "base64").toString();
          }
        });

        const { linkId, dataroomId, viewerId } = metadata;

        if (!linkId || !dataroomId) {
          throw { status_code: 403, body: "Missing required metadata" };
        }

        // Verify the session
        const session = await verifyDataroomSessionInPagesRouter(
          req as NextApiRequest,
          linkId,
          dataroomId,
        );

        if (!session?.viewerId || viewerId !== session.viewerId) {
          throw { status_code: 403, body: "Unauthorized" };
        }
      } else if (uploadId) {
        const upload = await getDatastore().getUpload(uploadId);
        const { linkId, dataroomId, viewerId, teamId, taskId } =
          upload.metadata ?? {};
        if (!linkId || !dataroomId || !viewerId || !teamId)
          throw { status_code: 403, body: "Unauthorized" };
        try {
          const authorizedTeam = await resolveViewerUploadTeamId(
            req as NextApiRequest,
            {
              teamId,
              linkId,
              dataroomId,
              viewerId,
              taskId: taskId ?? undefined,
            },
          );
          if (!uploadId.startsWith(`${authorizedTeam}/`))
            throw new Error("Invalid upload scope");
        } catch {
          throw { status_code: 403, body: "Unauthorized" };
        }
      }
    },
  });
}

let tusServer: ReturnType<typeof createTusServer> | undefined;

// CORS headers to allow custom domains
const setCorsHeaders = (req: NextApiRequest, res: NextApiResponse) => {
  // Set CORS headers
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Origin", req.headers.origin || "*");
  res.setHeader(
    "Access-Control-Allow-Methods",
    "POST, GET, OPTIONS, DELETE, PATCH, HEAD",
  );
  res.setHeader(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Upload-Length, Upload-Metadata, Upload-Offset, Tus-Resumable, Upload-Defer-Length, Upload-Concat",
  );
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Upload-Offset, Location, Upload-Length, Tus-Version, Tus-Resumable, Tus-Max-Size, Tus-Extension, Upload-Metadata, Upload-Defer-Length, Upload-Concat",
  );
};

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  // Handle CORS preflight requests
  if (req.method === "OPTIONS") {
    setCorsHeaders(req, res);
    return res.status(204).end();
  }

  // Set CORS headers for all requests
  setCorsHeaders(req, res);

  try {
    // Storage is needed only for active uploads, not while importing the route.
    tusServer ??= createTusServer();
    return tusServer.handle(req, res);
  } catch {
    return res.status(503).json({ message: "Upload storage is unavailable." });
  }
}
