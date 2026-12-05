// Importing from connected services into a project.
//
// Gmail: the person picks messages; each is fetched whole (RFC 822, with every
// attachment) and stored through the uploads module exactly as an uploaded
// .eml would be: the message becomes a document, and each attachment a
// document of its own beside it.
//
// Google Drive: the person picks files in Google's Picker, which grants this
// app (drive.file) those files alone; each is downloaded, a Google Doc, Sheet
// or Slides exported to DOCX, XLSX or PPTX, and stored the same way.
//
// Only the caller's own connection for the project's workspace is used, and
// only to read. The copy in Mike is a snapshot: later edits in Drive or Gmail
// do not reach it.

import { checkProjectAccess } from "../../lib/access";
import type { ConnectorOwner } from "../../lib/connectorOwner";
import {
  fetchGmailRawMessage,
  listGmailMessageSummaries,
  type GmailMessageSummary,
} from "../../lib/integrations/googleWorkspaceApi";
import {
  downloadGoogleDriveFileForImport,
} from "../../lib/integrations/googleDrive";
import { GoogleDriveUserError } from "../../lib/integrations/googleDriveHttp";
import {
  GoogleWorkspaceError,
  isWorkspaceProviderAvailable,
  loadWorkspaceGrant,
  workspaceAccessToken,
} from "../../lib/integrations/googleWorkspaceAuth";
import {
  failure,
  internalFailure,
  ok,
  type ServiceResult,
} from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import {
  uploadServerFilesToProject,
  type ServerUploadedFile,
} from "../uploads/uploads.service";

/** Messages imported per request; the picker pages at the same size. */
export const MAX_IMPORTED_MESSAGES = 20;

const NOT_CONNECTED =
  "Connect Gmail in Settings → Connectors for this workspace to import email.";

/** A stored email's name: its subject, made safe as a filename. */
export function emailFilename(subject: string): string {
  const stem = subject
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 150)
    .replace(/[. ]+$/, "");
  return `${stem || "Email"}.eml`;
}

type ProjectMailbox =
  | { ok: true; owner: ConnectorOwner; token: string }
  | { ok: false; result: ServiceResult<never> };

/**
 * The caller's Gmail connection in the project's workspace, after checking
 * they can open the project. A project the caller cannot open is "not found",
 * so its id reveals nothing.
 */
async function projectMailbox(
  db: Db,
  args: { userId: string; userEmail: string | undefined; projectId: string },
): Promise<ProjectMailbox> {
  const access = await checkProjectAccess(
    args.projectId,
    args.userId,
    args.userEmail,
    db,
  );
  if (!access.ok)
    return { ok: false, result: failure("not_found", "Project not found") };
  if (!isWorkspaceProviderAvailable("gmail"))
    return {
      ok: false,
      result: failure("unavailable", "Gmail is not available on this server.", "gmail_unavailable"),
    };
  const owner: ConnectorOwner = {
    userId: args.userId,
    orgId: access.project.org_id ?? null,
  };
  const grant = await loadWorkspaceGrant(db, owner, "gmail");
  if (!grant)
    return {
      ok: false,
      result: failure("conflict", NOT_CONNECTED, "gmail_not_connected"),
    };
  try {
    return { ok: true, owner, token: await workspaceAccessToken(db, owner, "gmail") };
  } catch (error) {
    if (error instanceof GoogleWorkspaceError)
      return {
        ok: false,
        result: failure("conflict", NOT_CONNECTED, "gmail_not_connected"),
      };
    throw error;
  }
}

/** A Google refusal the person can act on, or null for an unexpected failure. */
function googleFailure(error: unknown): ServiceResult<never> | null {
  if (error instanceof GoogleWorkspaceError)
    return failure("conflict", error.message, "gmail_request_failed");
  if (error instanceof GoogleDriveUserError)
    return failure(
      "conflict",
      error.message,
      error.code === "google_drive_auth_required"
        ? "google_drive_not_connected"
        : "google_drive_request_failed",
    );
  return null;
}

/** An uploads-module refusal as this module's service failure. */
function uploadFailure(
  uploaded: Extract<
    Awaited<ReturnType<typeof uploadServerFilesToProject>>,
    { ok: false }
  >,
  fallback: string,
): ServiceResult<never> {
  if (uploaded.kind === "internal") return internalFailure(uploaded.error);
  const detail =
    typeof uploaded.body.detail === "string" ? uploaded.body.detail : fallback;
  const code =
    typeof uploaded.body.code === "string" ? uploaded.body.code : undefined;
  return failure(
    uploaded.status === 403
      ? "forbidden"
      : uploaded.status === 404
        ? "not_found"
        : uploaded.status === 409 || uploaded.status === 429
          ? "conflict"
          : "validation",
    detail,
    code,
  );
}

export async function listImportableGmailMessages(
  db: Db,
  args: {
    userId: string;
    userEmail: string | undefined;
    projectId: string;
    query: string;
    pageToken?: string;
  },
): Promise<
  ServiceResult<{ messages: GmailMessageSummary[]; next_page_token: string | null }>
> {
  try {
    const mailbox = await projectMailbox(db, args);
    if (!mailbox.ok) return mailbox.result;
    const page = await listGmailMessageSummaries(
      mailbox.token,
      args.query,
      args.pageToken,
    );
    return ok({ messages: page.messages, next_page_token: page.nextPageToken });
  } catch (error) {
    return googleFailure(error) ?? internalFailure(error);
  }
}

export async function importGmailMessages(
  db: Db,
  args: {
    userId: string;
    userEmail: string | undefined;
    projectId: string;
    folderId: string | null;
    messageIds: string[];
  },
): Promise<ServiceResult<{ files: ServerUploadedFile[] }>> {
  const messageIds = [...new Set(args.messageIds)];
  if (messageIds.length === 0 || messageIds.length > MAX_IMPORTED_MESSAGES)
    return failure(
      "validation",
      `Choose between 1 and ${MAX_IMPORTED_MESSAGES} messages to import.`,
    );
  try {
    const mailbox = await projectMailbox(db, args);
    if (!mailbox.ok) return mailbox.result;
    const messages = await Promise.all(
      messageIds.map((id) => fetchGmailRawMessage(mailbox.token, id)),
    );
    const uploaded = await uploadServerFilesToProject(db, {
      userId: args.userId,
      userEmail: args.userEmail,
      projectId: args.projectId,
      folderId: args.folderId,
      files: messages.map((message) => ({
        filename: emailFilename(message.subject),
        bytes: message.bytes,
      })),
    });
    if (!uploaded.ok)
      return uploadFailure(uploaded, "The messages could not be imported.");
    return ok({ files: uploaded.data.files });
  } catch (error) {
    return googleFailure(error) ?? internalFailure(error);
  }
}

/** Files imported from Drive per request, as many as one upload session holds. */
export const MAX_IMPORTED_DRIVE_FILES = 20;

export async function importGoogleDriveFiles(
  db: Db,
  args: {
    userId: string;
    userEmail: string | undefined;
    projectId: string;
    folderId: string | null;
    fileIds: string[];
  },
): Promise<ServiceResult<{ files: ServerUploadedFile[] }>> {
  const fileIds = [...new Set(args.fileIds)];
  if (fileIds.length === 0 || fileIds.length > MAX_IMPORTED_DRIVE_FILES)
    return failure(
      "validation",
      `Choose between 1 and ${MAX_IMPORTED_DRIVE_FILES} files to import.`,
    );
  const access = await checkProjectAccess(
    args.projectId,
    args.userId,
    args.userEmail,
    db,
  );
  if (!access.ok) return failure("not_found", "Project not found");
  const owner: ConnectorOwner = {
    userId: args.userId,
    orgId: access.project.org_id ?? null,
  };
  try {
    const files = [];
    // One at a time: each download is bounded by the Drive limits, and
    // holding twenty at once would multiply that.
    for (const fileId of fileIds)
      files.push(await downloadGoogleDriveFileForImport(owner, fileId, db));
    const uploaded = await uploadServerFilesToProject(db, {
      userId: args.userId,
      userEmail: args.userEmail,
      projectId: args.projectId,
      folderId: args.folderId,
      files,
    });
    if (!uploaded.ok)
      return uploadFailure(uploaded, "The files could not be imported.");
    return ok({ files: uploaded.data.files });
  } catch (error) {
    return googleFailure(error) ?? internalFailure(error);
  }
}
