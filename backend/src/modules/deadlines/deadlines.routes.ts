// HTTP layer for a project's deadlines.
//
// Handlers read the caller off res.locals, hand the raw payload to
// deadlines.service and map its `ServiceResult`s onto status codes and JSON.

import { Router } from "express";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { requireAuth } from "../../middleware/auth";
import { sendServiceFailure } from "../../lib/serviceResult";
import { createServerSupabase } from "../../lib/supabase";
import { resolveWorkspaceFilter, sendWorkspaceFailure } from "../../lib/workspace";
import {
  createDeadline,
  deleteDeadline,
  listDeadlines,
  updateDeadline,
} from "./deadlines.service";

export const deadlinesRouter = Router();

deadlinesRouter.get(
  "/",
  requireAuth,
  asyncRoute(async (req, res) => {
    const db = createServerSupabase();
    const userId = res.locals.userId as string;
    const workspace = await resolveWorkspaceFilter(db, userId, req.query.workspace);
    if (!workspace.ok) return void sendWorkspaceFailure(res, workspace);
    const projectId = req.query.project_id;
    const result = await listDeadlines(db, {
      userId,
      userEmail: res.locals.userEmail as string | undefined,
      projectId: typeof projectId === "string" && projectId ? projectId : undefined,
      workspace: workspace.workspace,
      includeCompleted: req.query.include_completed === "1",
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json({ deadlines: result.data });
  }),
);

deadlinesRouter.post(
  "/",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await createDeadline(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

deadlinesRouter.patch(
  "/:deadlineId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await updateDeadline(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      deadlineId: req.params.deadlineId,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

deadlinesRouter.delete(
  "/:deadlineId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await deleteDeadline(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      deadlineId: req.params.deadlineId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

deadlinesRouter.use(routerErrorHandler("[deadlines]"));
