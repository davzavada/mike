// Files the server already holds (a message fetched from Gmail) entering the
// same upload protocol a browser upload does: one session, its bytes put at
// the staging paths the manifest assigned, then each file completed, which
// seals it and queues the worker. Everything after that is identical to a
// browser upload, so an imported email is stored, previewed, split into its
// attachments and indexed exactly as an uploaded .eml is.

import { randomUUID } from "node:crypto";

import { uploadSessionRateLimitConfiguration } from "../../lib/runtimeConfig";
import { uploadFile } from "../../lib/storage";
import type { Db } from "../../lib/supabase";
import { validateDestinationAccess } from "./uploads.access";
import {
  parseUploadSessionRequest,
  UploadSessionValidationError,
} from "./uploads.manifest";
import {
  cancelUploadSession,
  completeUploadSessionFile,
  createUploadSession,
} from "./uploads.sessions";
import { failure, internalFailure, type UploadResult } from "./uploads.shared";

export type ServerFile = {
  filename: string;
  bytes: Buffer;
};

export type ServerUploadedFile = {
  filename: string;
  /** The document the worker is creating. */
  document_id: string;
  /** Its first version. */
  version_id: string;
};

/**
 * Create documents in a project from bytes the server holds. The caller has
 * already fetched the bytes on the user's behalf; destination access is
 * checked here, as it is for a browser upload.
 */
export async function uploadServerFilesToProject(
  db: Db,
  args: {
    userId: string;
    userEmail: string | undefined;
    projectId: string;
    folderId: string | null;
    files: ServerFile[];
  },
): Promise<UploadResult<{ session_id: string; files: ServerUploadedFile[] }>> {
  const sessionId = randomUUID();
  const clientIds = args.files.map((_, index) => `server-${index}`);
  let manifest;
  try {
    manifest = parseUploadSessionRequest(
      {
        purpose: "document_create",
        destination: {
          scope: "project",
          project_id: args.projectId,
          ...(args.folderId ? { folder_id: args.folderId } : {}),
        },
        files: args.files.map((file, index) => ({
          client_id: clientIds[index],
          filename: file.filename,
          size_bytes: file.bytes.byteLength,
        })),
      },
      args.userId,
      sessionId,
    );
  } catch (error) {
    if (error instanceof UploadSessionValidationError) {
      return failure(error.status, { code: error.code, detail: error.message });
    }
    throw error;
  }

  const access = await validateDestinationAccess(
    manifest,
    args.userId,
    args.userEmail,
    db,
  );
  if (!access.ok) return access;

  const created = await createUploadSession(db, {
    sessionId,
    userId: args.userId,
    manifest,
    hourlySessionLimit:
      uploadSessionRateLimitConfiguration().sessionCreationMaxPerHour,
  });
  if (!created.ok) return created;

  try {
    for (const [index, file] of manifest.files.entries()) {
      const bytes = args.files[index].bytes;
      await uploadFile(
        file.staging_storage_path,
        bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
        file.content_type,
      );
    }
  } catch (error) {
    // Nothing was handed to the worker: drop the session and what it staged.
    await cancelUploadSession(db, sessionId, args.userId).catch(() => undefined);
    return internalFailure(error, 503);
  }

  for (const file of manifest.files) {
    const completed = await completeUploadSessionFile(db, {
      sessionId,
      fileId: file.id,
      userId: args.userId,
      failed: false,
    });
    if (!completed.ok) return completed;
  }

  return {
    ok: true,
    data: {
      session_id: sessionId,
      files: manifest.files.map((file) => ({
        filename: file.filename,
        document_id: file.resource_id,
        version_id: file.id,
      })),
    },
  };
}
