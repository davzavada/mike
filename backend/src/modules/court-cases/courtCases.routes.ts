// HTTP layer for the court cases a project follows in infoSoud.

import { Router } from "express";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { requireAuth } from "../../middleware/auth";
import { sendServiceFailure } from "../../lib/serviceResult";
import { createServerSupabase } from "../../lib/supabase";
import { resolveWorkspaceFilter, sendWorkspaceFailure } from "../../lib/workspace";
import {
  connectCourtCase,
  disconnectCourtCase,
  listCourtCases,
  listInfosoudCourts,
  markCourtCaseSeen,
  refreshCourtCaseNow,
} from "./courtCases.service";

export const courtCasesRouter = Router();

courtCasesRouter.get(
  "/",
  requireAuth,
  asyncRoute(async (req, res) => {
    const db = createServerSupabase();
    const userId = res.locals.userId as string;
    const workspace = await resolveWorkspaceFilter(db, userId, req.query.workspace);
    if (!workspace.ok) return void sendWorkspaceFailure(res, workspace);
    const projectId = req.query.project_id;
    const result = await listCourtCases(db, {
      userId,
      userEmail: res.locals.userEmail as string | undefined,
      projectId: typeof projectId === "string" && projectId ? projectId : undefined,
      workspace: workspace.workspace,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json({ court_cases: result.data });
  }),
);

// The courts a case can be connected at. A fixed list, the same for everybody.
courtCasesRouter.get(
  "/courts",
  requireAuth,
  asyncRoute(async (_req, res) => {
    res.json({ courts: listInfosoudCourts() });
  }),
);

courtCasesRouter.post(
  "/",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await connectCourtCase(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      body: req.body,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(201).json(result.data);
  }),
);

courtCasesRouter.post(
  "/:courtCaseId/refresh",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await refreshCourtCaseNow(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      courtCaseId: req.params.courtCaseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

courtCasesRouter.post(
  "/:courtCaseId/seen",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await markCourtCaseSeen(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      courtCaseId: req.params.courtCaseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
  }),
);

courtCasesRouter.delete(
  "/:courtCaseId",
  requireAuth,
  asyncRoute(async (req, res) => {
    const result = await disconnectCourtCase(createServerSupabase(), {
      userId: res.locals.userId as string,
      userEmail: res.locals.userEmail as string | undefined,
      courtCaseId: req.params.courtCaseId,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.status(204).send();
  }),
);

courtCasesRouter.use(routerErrorHandler("[court-cases]"));
