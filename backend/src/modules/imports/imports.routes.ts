// HTTP layer for importing from connected services (Gmail, Google Drive)
// into a project. The handlers parse the
// request, call the service, and map its typed result onto a response.

import { Router } from "express";
import { z } from "zod";

import { sendServiceFailure } from "../../lib/serviceResult";
import { createServerSupabase } from "../../lib/supabase";
import { requireAuth } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import {
  importGmailMessages,
  importGoogleDriveFiles,
  listImportableGmailMessages,
  MAX_IMPORTED_DRIVE_FILES,
  MAX_IMPORTED_MESSAGES,
} from "./imports.service";

export const importsRouter = Router();

const listQuerySchema = z
  .object({
    project_id: z.string().uuid(),
    q: z.string().max(2000).default(""),
    page_token: z.string().max(512).optional(),
  })
  .strict();

const importBodySchema = z
  .object({
    project_id: z.string().uuid(),
    folder_id: z.string().uuid().nullable().optional(),
    message_ids: z
      .array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
      .min(1)
      .max(MAX_IMPORTED_MESSAGES),
  })
  .strict();

// GET /imports/gmail/messages?project_id=&q=&page_token=
importsRouter.get(
  "/gmail/messages",
  requireAuth,
  asyncRoute(async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success)
      return void res.status(400).json({ detail: "Invalid search." });
    const result = await listImportableGmailMessages(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      projectId: parsed.data.project_id,
      query: parsed.data.q,
      pageToken: parsed.data.page_token,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

// POST /imports/gmail
importsRouter.post(
  "/gmail",
  requireAuth,
  asyncRoute(async (req, res) => {
    const parsed = importBodySchema.safeParse(req.body ?? {});
    if (!parsed.success)
      return void res.status(400).json({ detail: "Invalid import request." });
    const result = await importGmailMessages(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      projectId: parsed.data.project_id,
      folderId: parsed.data.folder_id ?? null,
      messageIds: parsed.data.message_ids,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

const driveImportBodySchema = z
  .object({
    project_id: z.string().uuid(),
    folder_id: z.string().uuid().nullable().optional(),
    file_ids: z
      .array(z.string().regex(/^[A-Za-z0-9_-]{1,256}$/))
      .min(1)
      .max(MAX_IMPORTED_DRIVE_FILES),
  })
  .strict();

// POST /imports/google-drive
importsRouter.post(
  "/google-drive",
  requireAuth,
  asyncRoute(async (req, res) => {
    const parsed = driveImportBodySchema.safeParse(req.body ?? {});
    if (!parsed.success)
      return void res.status(400).json({ detail: "Invalid import request." });
    const result = await importGoogleDriveFiles(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      projectId: parsed.data.project_id,
      folderId: parsed.data.folder_id ?? null,
      fileIds: parsed.data.file_ids,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

importsRouter.use(routerErrorHandler("[imports]"));
