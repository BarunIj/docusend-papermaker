import { NextRequest, NextResponse } from "next/server";

import { isViewerAssigned } from "@/ee/features/request-lists/lib/assignments";
import { getVerifiedTaskFile } from "@/ee/features/request-lists/lib/verified-upload";
import {
  assignmentFields,
  getAssignedUploadTask,
  resolveRequestListViewer,
  viewerTaskScope,
} from "@/ee/features/request-lists/lib/viewer-access";
import { runs } from "@trigger.dev/sdk";
import { waitUntil } from "@vercel/functions";

import { processDocument } from "@/lib/api/documents/process-document";
import { verifyDataroomSession } from "@/lib/auth/dataroom-auth";
import { DocumentData } from "@/lib/documents/create-document";
import prisma from "@/lib/prisma";
import { sendDataroomChangeNotificationTask } from "@/lib/trigger/dataroom-change-notification";
import { sendDataroomUploadNotificationTask } from "@/lib/trigger/dataroom-upload-notification";
import { supportsAdvancedExcelMode } from "@/lib/utils/get-content-type";
import { sanitizePlainText } from "@/lib/utils/sanitize-html";

class RequestUploadUnavailable extends Error {}

/**
 * GET /api/links/[id]/upload?dataroomId=xxx
 * Returns the viewer's previously uploaded documents for this dataroom.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const linkId = params.id;
    const dataroomId = request.nextUrl.searchParams.get("dataroomId");

    if (!linkId || !dataroomId) {
      return NextResponse.json(
        { message: "Missing required parameters" },
        { status: 400 },
      );
    }

    // Verify the dataroom session
    const dataroomSession = await verifyDataroomSession(
      request,
      linkId,
      dataroomId,
    );

    if (!dataroomSession || !dataroomSession.viewerId) {
      return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    }

    const { viewerId } = dataroomSession;

    // Fetch the viewer's uploads for this dataroom
    const uploads = await prisma.documentUpload.findMany({
      where: {
        viewerId,
        dataroomId,
        linkId,
      },
      select: {
        id: true,
        documentId: true,
        dataroomDocumentId: true,
        originalFilename: true,
        uploadedAt: true,
        document: {
          select: {
            id: true,
            name: true,
            type: true,
            versions: {
              where: { isPrimary: true },
              select: {
                id: true,
                hasPages: true,
              },
              take: 1,
            },
          },
        },
        dataroomDocument: {
          select: {
            folderId: true,
          },
        },
      },
      orderBy: { uploadedAt: "desc" },
    });

    const formattedUploads = uploads.map((upload) => {
      const fileType = upload.document?.type ?? "";
      const hasPages = upload.document?.versions?.[0]?.hasPages ?? false;
      const needsProcessing = ["pdf", "docs", "slides"].includes(fileType);
      const isComplete = !needsProcessing || hasPages;

      return {
        id: upload.id,
        documentId: upload.documentId,
        dataroomDocumentId: upload.dataroomDocumentId,
        documentVersionId: upload.document?.versions?.[0]?.id ?? null,
        name: upload.originalFilename ?? upload.document?.name ?? "Unknown",
        fileType,
        folderId: upload.dataroomDocument?.folderId ?? null,
        uploadedAt: upload.uploadedAt,
        status: isComplete ? "complete" : "processing",
      };
    });

    return NextResponse.json({ uploads: formattedUploads });
  } catch (error) {
    console.error("Error fetching viewer uploads:", error);
    return NextResponse.json(
      { message: "Error fetching uploads" },
      { status: 500 },
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } },
) {
  try {
    const linkId = params.id;
    const body = await request.json();
    const { documentData, dataroomId, folderId, taskId } = body as {
      documentData: DocumentData;
      dataroomId: string;
      folderId?: string;
      taskId?: string;
    };

    if (
      !linkId ||
      !documentData ||
      typeof dataroomId !== "string" ||
      !dataroomId ||
      (taskId !== undefined &&
        (typeof taskId !== "string" || !taskId || taskId.length > 128))
    ) {
      return NextResponse.json(
        { message: "Missing required parameters" },
        { status: 400 },
      );
    }

    // 0. Verify the dataroom session
    const dataroomSession = await verifyDataroomSession(
      request,
      linkId,
      dataroomId,
    );

    if (!dataroomSession || !dataroomSession.viewerId) {
      return NextResponse.json(
        { message: "You need to be logged in to upload a document." },
        { status: 401 },
      );
    }

    // Check if the link exists and has visitor upload enabled
    const link = await prisma.link.findUnique({
      where: { id: linkId, dataroomId },
      select: {
        id: true,
        name: true,
        enableUpload: true,
        enableNotification: true,
        uploadFolderIds: true,
        dataroomId: true,
        teamId: true,
        team: {
          select: {
            plan: true,
            enableExcelAdvancedMode: true,
          },
        },
        dataroom: {
          select: {
            enableVisitorUploadChangeNotifications: true,
          },
        },
      },
    });

    if (
      !link ||
      link.dataroomId !== dataroomId ||
      !link.teamId ||
      (!taskId && !link.enableUpload)
    ) {
      return NextResponse.json(
        { message: "Uploads not allowed for this link" },
        { status: 403 },
      );
    }

    const { viewerId, viewId } = dataroomSession;
    const teamId = link.teamId;

    // Check if the viewer exists
    const viewer = await prisma.viewer.findUnique({
      where: {
        id: viewerId,
        teamId: link.teamId,
        views: { some: { id: viewId } },
      },
      select: { id: true },
    });

    if (!viewer) {
      return NextResponse.json(
        { message: "Viewer not found" },
        { status: 404 },
      );
    }

    if (typeof documentData.name !== "string") {
      return NextResponse.json(
        { message: "Document name is required" },
        { status: 400 },
      );
    }

    const sanitizedDocumentName = sanitizePlainText(documentData.name);
    if (!sanitizedDocumentName) {
      return NextResponse.json(
        { message: "Document name is required" },
        { status: 400 },
      );
    }

    if (sanitizedDocumentName.length > 255) {
      return NextResponse.json(
        { message: "Document name too long" },
        { status: 400 },
      );
    }

    const requestViewer = taskId
      ? await resolveRequestListViewer(dataroomSession)
      : null;
    const assignedTask =
      requestViewer && requestViewer.teamId === teamId && taskId
        ? await getAssignedUploadTask(requestViewer, taskId)
        : null;
    if (taskId && !assignedTask) throw new RequestUploadUnavailable();

    const verifiedFile = assignedTask
      ? await getVerifiedTaskFile(documentData.key, documentData.storageType, {
          teamId,
          taskId: assignedTask.id,
          viewerId,
          linkId,
          dataroomId,
        }).catch(() => null)
      : null;
    if (assignedTask && !verifiedFile) throw new RequestUploadUnavailable();

    const uploadData = verifiedFile
      ? { ...documentData, ...verifiedFile, numPages: undefined }
      : documentData;
    const updatedDocumentData = {
      ...uploadData,
      name: sanitizedDocumentName,
      enableExcelAdvancedMode:
        uploadData.supportedFileType === "sheet" &&
        link.team?.enableExcelAdvancedMode &&
        supportsAdvancedExcelMode(uploadData.contentType),
    };

    // 2. Resolve the target dataroom folder.
    //
    // Semantics:
    //   - Admin selected 0 folders  → visitor can upload anywhere (use folderId
    //     from the request, validated against the dataroom).
    //   - Admin selected 1+ folders → the visitor-supplied folderId must be
    //     inside that allow-list. If it isn't (e.g. the visitor is currently
    //     browsing another folder), fall back to the first allowed folder so
    //     uploads never silently escape the allow-list.
    const allowedUploadFolderIds = Array.isArray(link.uploadFolderIds)
      ? link.uploadFolderIds.filter(
          (id): id is string => typeof id === "string" && !!id,
        )
      : [];

    let dataroomFolderId: string | null = null;

    if (assignedTask?.uploadFolderId) {
      const destination = await prisma.dataroomFolder.findFirst({
        where: { id: assignedTask.uploadFolderId, dataroomId },
        select: { id: true },
      });
      if (!destination) throw new RequestUploadUnavailable();
      dataroomFolderId = destination.id;
    } else if (allowedUploadFolderIds.length === 0) {
      // No restriction: validate the visitor-chosen folder belongs to this
      // dataroom before using it.
      if (folderId) {
        const dataroomFolder = await prisma.dataroomFolder.findUnique({
          where: { id: folderId, dataroomId },
          select: { id: true },
        });
        dataroomFolderId = dataroomFolder?.id ?? null;
      }
    } else {
      // Restricted: look up all allowed folders in one query and prefer the
      // one the visitor is currently in if it's on the list.
      const allowedFolders = await prisma.dataroomFolder.findMany({
        where: {
          id: { in: allowedUploadFolderIds },
          dataroomId,
        },
        select: { id: true },
      });
      const allowedSet = new Set(allowedFolders.map((f) => f.id));

      if (folderId && allowedSet.has(folderId)) {
        dataroomFolderId = folderId;
      } else {
        // Preserve admin-selected ordering so the first allowed folder wins
        // when the visitor isn't currently inside one of the allowed folders.
        dataroomFolderId =
          allowedUploadFolderIds.find((id) => allowedSet.has(id)) ?? null;
      }
    }

    const document = await processDocument({
      documentData: updatedDocumentData,
      teamId,
      teamPlan: link.team?.plan ?? "free",
      isExternalUpload: true,
    });

    const newDataroomDocument = await prisma
      .$transaction(
        async (tx) => {
          if (assignedTask && requestViewer) {
            // Resolve the current viewer and group membership in the same
            // transaction as the status change and attachment.
            const currentViewer = await tx.viewer.findFirst({
              where: {
                id: viewerId,
                teamId,
                views: {
                  some: { id: viewId, linkId, dataroomId, verified: true },
                },
              },
              select: {
                email: true,
                groups: {
                  where: { group: { teamId, dataroomId } },
                  select: { groupId: true },
                },
              },
            });
            if (!currentViewer || dataroomSession.expiresAt <= Date.now()) {
              throw new RequestUploadUnavailable();
            }
            const currentContext = {
              ...requestViewer,
              email: currentViewer.email,
              groupIds: new Set(
                currentViewer.groups.map(({ groupId }) => groupId),
              ),
            };
            const scope = {
              ...viewerTaskScope(currentContext),
              id: assignedTask.id,
              type: "UPLOAD",
              status: { in: ["OPEN", "IN_PROGRESS"] },
              uploadFolderId: assignedTask.uploadFolderId,
              dataroom: {
                teamId,
                requestListEnabled: true,
                isFrozen: false,
                links: {
                  some: {
                    id: linkId,
                    teamId,
                    isArchived: false,
                    deletedAt: null,
                    OR: [
                      { expiresAt: null },
                      { expiresAt: { gt: new Date() } },
                    ],
                    uploadFolderIds: { equals: link.uploadFolderIds },
                  },
                },
              },
            };
            const task = await tx.task.findFirst({
              where: scope,
              select: {
                status: true,
                assignments: { select: assignmentFields },
              },
            });
            if (
              !task ||
              !isViewerAssigned(task.assignments, currentContext) ||
              (dataroomFolderId &&
                !(await tx.dataroomFolder.findFirst({
                  where: { id: dataroomFolderId, dataroomId },
                  select: { id: true },
                }))) ||
              (await tx.documentUpload.findFirst({
                where: {
                  taskId,
                  teamId,
                  document: { originalFile: uploadData.key },
                },
                select: { id: true },
              }))
            ) {
              throw new RequestUploadUnavailable();
            }
            const submitted = await tx.task.updateMany({
              where: { ...scope, status: task.status },
              data: { status: "SUBMITTED" },
            });
            if (submitted.count !== 1) throw new RequestUploadUnavailable();
            await tx.taskActivity.create({
              data: {
                taskId: assignedTask.id,
                viewerId,
                viewId,
                type: "UPLOADED",
                fromStatus: task.status,
                toStatus: "SUBMITTED",
              },
            });
          }
          const roomDocument = await tx.dataroomDocument.create({
            data: {
              dataroomId,
              documentId: document.id,
              folderId: dataroomFolderId,
            },
          });
          await tx.documentUpload.create({
            data: {
              documentId: document.id,
              viewerId,
              viewId,
              linkId,
              originalFilename: document.name,
              fileSize: uploadData.fileSize ?? 0,
              numPages: document.numPages,
              mimeType: document.contentType,
              dataroomId,
              dataroomDocumentId: roomDocument.id,
              teamId,
              taskId: assignedTask?.id,
            },
          });
          return roomDocument;
        },
        assignedTask ? { isolationLevel: "Serializable" } : undefined,
      )
      .catch(async (error) => {
        if (assignedTask) {
          // Remove an unlinked row if permission changed after processing began.
          await prisma.document.deleteMany({
            where: {
              id: document.id,
              teamId,
              isExternalUpload: true,
              datarooms: { none: {} },
              uploadedDocument: { none: {} },
              links: { none: {} },
            },
          });
        }
        throw error;
      });

    // 4. Send upload notification to team if enabled
    if (link.enableNotification) {
      try {
        // Cancel any existing pending notification runs for this viewer+dataroom+link
        // Note: runs.list tag filter uses OR logic, so we must post-filter
        // to ensure we only cancel runs matching ALL three tags
        const requiredTags = [
          `dataroom_${dataroomId}`,
          `link_${linkId}`,
          `viewer_${viewerId}`,
        ];
        const allRuns = await runs.list({
          taskIdentifier: ["send-dataroom-upload-notification"],
          tag: requiredTags,
          status: ["DELAYED", "QUEUED"],
          period: "10m",
        });

        const matchingRuns = allRuns.data.filter((run) =>
          requiredTags.every((tag) => run.tags?.includes(tag)),
        );

        await Promise.all(matchingRuns.map((run) => runs.cancel(run.id)));

        // Trigger a new notification with 5-minute delay to batch uploads
        waitUntil(
          sendDataroomUploadNotificationTask.trigger(
            {
              dataroomId,
              linkId,
              viewerId,
              teamId: link.teamId,
            },
            {
              idempotencyKey: `upload-notification-${link.teamId}-${dataroomId}-${linkId}-${viewerId}-${newDataroomDocument.id}`,
              tags: [
                `team_${link.teamId}`,
                `dataroom_${dataroomId}`,
                `link_${linkId}`,
                `viewer_${viewerId}`,
              ],
              delay: new Date(Date.now() + 5 * 60 * 1000), // 5 minute delay
            },
          ),
        );
      } catch (error) {
        console.error("Error triggering upload notification:", error);
      }
    }

    // 5. Notify other dataroom visitors about the new upload (each visitor gets their own email)
    //    Uses cancel-and-retrigger as a debounce: cancelled runs' document IDs
    //    are accumulated into the new run so no uploads are lost.
    if (link.dataroom?.enableVisitorUploadChangeNotifications) {
      try {
        const existingChangeRuns = await runs.list({
          taskIdentifier: ["send-dataroom-change-notification"],
          tag: [`dataroom_${dataroomId}`, `visitor_upload_${viewerId}`],
          status: ["DELAYED", "QUEUED"],
          period: "15m",
        });

        const matchingChangeRuns = existingChangeRuns.data.filter(
          (run) =>
            run.tags?.includes(`dataroom_${dataroomId}`) &&
            run.tags?.includes(`visitor_upload_${viewerId}`),
        );

        let accumulatedDocIds: string[] = [newDataroomDocument.id];
        for (const run of matchingChangeRuns) {
          const fullRun = await runs.retrieve(run.id);
          const existingIds = (
            fullRun.payload as { dataroomDocumentIds?: string[] } | undefined
          )?.dataroomDocumentIds;
          if (Array.isArray(existingIds)) {
            accumulatedDocIds.push(...existingIds);
          }
        }
        accumulatedDocIds = [...new Set(accumulatedDocIds)];

        await Promise.all(matchingChangeRuns.map((run) => runs.cancel(run.id)));

        waitUntil(
          sendDataroomChangeNotificationTask.trigger(
            {
              dataroomId,
              dataroomDocumentIds: accumulatedDocIds,
              senderUserId: null,
              teamId: link.teamId,
              excludeViewerId: viewerId,
            },
            {
              idempotencyKey: `visitor-change-notification-${link.teamId}-${dataroomId}-${viewerId}-${Date.now()}`,
              tags: [
                `team_${link.teamId}`,
                `dataroom_${dataroomId}`,
                `visitor_upload_${viewerId}`,
              ],
              delay: new Date(Date.now() + 10 * 60 * 1000),
            },
          ),
        );
      } catch (error) {
        console.error(
          "Error triggering visitor upload change notification:",
          error,
        );
      }
    }

    // Return document data for optimistic UI rendering
    return NextResponse.json({
      success: true,
      document: {
        id: document.id,
        name: document.name,
        dataroomDocumentId: newDataroomDocument.id,
        documentVersionId: document.versions[0]?.id,
        folderId: dataroomFolderId,
        fileType: document.type,
        hasPages: (document.numPages ?? 0) > 0,
        createdAt: document.createdAt,
      },
    });
  } catch (error) {
    if (error instanceof RequestUploadUnavailable) {
      return NextResponse.json(
        {
          message:
            "This upload request is no longer available or the file could not be verified.",
        },
        { status: 403 },
      );
    }
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "P2034"
    ) {
      return NextResponse.json(
        { message: "The request changed. Refresh and try again." },
        { status: 409 },
      );
    }
    console.error("Error uploading document:", error);
    return NextResponse.json(
      { message: "Error uploading document" },
      { status: 500 },
    );
  }
}
