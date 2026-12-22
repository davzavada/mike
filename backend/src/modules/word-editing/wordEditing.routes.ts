// HTTP layer of editing in desktop Word.
//
//   POST   /word-sessions/:documentId        the link Word opens (signed in)
//   DELETE /word-sessions/:documentId        cancel a reservation (signed in)
//   *      /word-edit/<token>/<name>.docx    the document, over WebDAV
//
// Word carries no login of ours, so the token in the path is the
// authorization, and the WebDAV router is mounted ahead of the CORS
// middleware, which would otherwise answer Word's OPTIONS itself.

import express, { Router, type Request, type Response } from "express";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import { requireAuth } from "../../middleware/auth";
import { ExtractionBusyError } from "../../lib/extraction/isolated";
import { setOperation } from "../../lib/observability/sentry";
import { sendServiceFailure } from "../../lib/serviceResult";
import { createServerSupabase } from "../../lib/supabase";
import {
    DOCUMENT_METHODS,
    FOLDER_METHODS,
    cancelWordReservation,
    describeSession,
    isWordEditMode,
    lockGranted,
    lockSession,
    lockedError,
    multistatus,
    noteContentSeen,
    openInWord,
    patchAccepted,
    patchedProperties,
    presentedLockTokens,
    readContent,
    refreshLock,
    requestedLock,
    requestedProperties,
    resolveWordSession,
    saveFromWord,
    unlockSession,
    wordEditBaseUrl,
    type WordSession,
} from "./wordEditing.service";

// ---------------------------------------------------------------------------
// The web app
// ---------------------------------------------------------------------------

export const wordSessionsRouter = Router();

// Body `{ "mode": "same_version" | "new_version" }`: what a save does.
wordSessionsRouter.post("/:documentId", requireAuth, asyncRoute(async (req, res) => {
    setOperation("documents.open_in_word");
    const mode: unknown = req.body?.mode ?? "same_version";
    if (!isWordEditMode(mode))
        return void res.status(400).json({ detail: "mode is not valid" });
    const result = await openInWord(createServerSupabase(), {
        documentId: req.params.documentId,
        userId: res.locals.userId as string,
        userEmail: res.locals.userEmail as string | undefined,
        mode,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    // The link opens the document without a login; no cache may keep it.
    res.setHeader("Cache-Control", "no-store");
    res.json(result.data);
}));

wordSessionsRouter.delete("/:documentId", requireAuth, asyncRoute(async (req, res) => {
    setOperation("documents.cancel_word_reservation");
    const result = await cancelWordReservation(createServerSupabase(), {
        documentId: req.params.documentId,
        userId: res.locals.userId as string,
        userEmail: res.locals.userEmail as string | undefined,
    });
    if (!result.ok) return void sendServiceFailure(res, result);
    res.json(result.data);
}));

wordSessionsRouter.use(routerErrorHandler("[word-sessions]"));

// ---------------------------------------------------------------------------
// Word
// ---------------------------------------------------------------------------

export const wordEditingRouter = Router();

const XML_TYPE = "application/xml; charset=utf-8";
/** The same ceiling as an uploaded document. */
const MAX_DOCUMENT_SIZE = "100mb";

function davHeaders(res: Response, methods: string): void {
    // Class 2 is what makes Word try to lock, and so to edit at all.
    res.setHeader("DAV", "1, 2");
    res.setHeader("MS-Author-Via", "DAV");
    res.setHeader("Allow", methods);
    res.setHeader("Public", methods);
}

function answerOptions(res: Response, methods: string): void {
    davHeaders(res, methods);
    res.setHeader("Content-Length", "0");
    res.status(200).end();
}

function sendXml(res: Response, status: number, body: string): void {
    res.status(status).setHeader("Content-Type", XML_TYPE);
    res.end(body);
}

function bodyText(req: Request): string {
    return Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
}

/**
 * The path the client used. The host in front of the backend serves it under
 * /api, which is gone from the URL by the time it gets here.
 */
function publicPath(req: Request): string {
    return `/api${req.originalUrl.split("?")[0]}`;
}

const xmlBody = express.raw({ type: () => true, limit: "64kb" });
const fileBody = express.raw({ type: () => true, limit: MAX_DOCUMENT_SIZE });

wordEditingRouter.use((_req, res, next) => {
    if (!wordEditBaseUrl()) return void res.status(404).end();
    // Cloudflare caches .docx by default; "private" keeps every copy out of it.
    res.setHeader("Cache-Control", "private, max-age=0, must-revalidate");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
});

// The folders above the document. Word may ask what the server can do before
// it asks for the file; it learns that and nothing else.
wordEditingRouter.options(["/", "/:token"], (_req, res) =>
    answerOptions(res, FOLDER_METHODS),
);

const DOCUMENT = "/:token/:name";

wordEditingRouter.options(DOCUMENT, (_req, res) => answerOptions(res, DOCUMENT_METHODS));

const sessionOf = (res: Response) => res.locals.wordSession as WordSession;

// Before any body is read: a wrong link gets nothing, whatever it sends.
wordEditingRouter.all(DOCUMENT, (req, res, next) => {
    setOperation("documents.word_webdav");
    const { token, name } = req.params;
    resolveWordSession(createServerSupabase(), token, name).then((session) => {
        if (!session) return void res.status(404).end();
        res.locals.wordSession = session;
        next();
    }, next);
});

// Express answers HEAD through GET.
wordEditingRouter.get(DOCUMENT, asyncRoute(async (req, res) => {
    const session = sessionOf(res);
    const document = await describeSession(session, publicPath(req));
    davHeaders(res, DOCUMENT_METHODS);
    res.setHeader("Content-Type", document.contentType!);
    res.setHeader("ETag", document.etag!);
    res.setHeader("Last-Modified", document.modifiedAt.toUTCString());
    if (req.method === "HEAD") {
        if (document.size !== undefined)
            res.setHeader("Content-Length", String(document.size));
        return void res.status(200).end();
    }
    if (req.fresh) {
        await noteContentSeen(createServerSupabase(), session);
        return void res.status(304).end();
    }
    const bytes = await readContent(session);
    if (!bytes) return void res.status(404).end();
    await noteContentSeen(createServerSupabase(), session);
    res.setHeader("Content-Length", String(bytes.length));
    res.status(200).end(bytes);
}));

wordEditingRouter.propfind(DOCUMENT, xmlBody, asyncRoute(async (req, res) => {
    const document = await describeSession(sessionOf(res), publicPath(req));
    davHeaders(res, DOCUMENT_METHODS);
    sendXml(res, 207, multistatus([document], requestedProperties(bodyText(req)), Date.now()));
}));

wordEditingRouter.proppatch(DOCUMENT, xmlBody, (req, res) => {
    sendXml(res, 207, patchAccepted(publicPath(req), patchedProperties(bodyText(req))));
});

wordEditingRouter.lock(DOCUMENT, xmlBody, asyncRoute(async (req, res) => {
    const db = createServerSupabase();
    const session = sessionOf(res);
    const href = publicPath(req);
    const wanted = requestedLock(bodyText(req));
    if (wanted) {
        // Nobody edits a Word file together with a shared lock.
        const taken = wanted.shared ? "forbidden" : await lockSession(db, session, wanted.owner);
        if (taken === "forbidden") return void res.status(403).end();
        if (taken === "held") return sendXml(res, 423, lockedError(href));
    } else if (
        !(await refreshLock(db, session, presentedLockTokens(req.headers.if as string | undefined)))
    ) {
        return void res.status(412).end();
    }
    const document = await describeSession(session, href);
    davHeaders(res, DOCUMENT_METHODS);
    res.setHeader("Lock-Token", `<${document.lock!.token}>`);
    sendXml(res, 200, lockGranted(document, Date.now()));
}));

wordEditingRouter.unlock(DOCUMENT, asyncRoute(async (req, res) => {
    const released = await unlockSession(
        createServerSupabase(),
        sessionOf(res),
        presentedLockTokens(req.headers["lock-token"] as string | undefined),
    );
    res.status(released ? 204 : 409).end();
}));

wordEditingRouter.put(DOCUMENT, fileBody, asyncRoute(async (req, res) => {
    const bytes: unknown = req.body;
    // Word may probe with an empty file; that is never the document.
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) return void res.status(400).end();
    try {
        const saved = await saveFromWord(createServerSupabase(), sessionOf(res), bytes, {
            tokens: presentedLockTokens(
                req.headers.if as string | undefined,
                req.headers["lock-token"] as string | undefined,
            ),
            ifMatch: req.headers["if-match"],
        });
        switch (saved.kind) {
            case "forbidden":
                return void res.status(403).end();
            case "held":
                return sendXml(res, 423, lockedError(publicPath(req)));
            case "changed":
                return void res.status(412).end();
            case "invalid":
                return void res.status(415).end();
            default:
                res.setHeader("ETag", saved.etag);
                res.setHeader("Last-Modified", saved.modifiedAt.toUTCString());
                return void res.status(204).end();
        }
    } catch (error) {
        if (!(error instanceof ExtractionBusyError)) throw error;
        // Word reports a failed save and the person saves again.
        res.setHeader("Retry-After", "10");
        res.status(503).end();
    }
}));

wordEditingRouter.all(DOCUMENT, (_req, res) => {
    res.setHeader("Allow", DOCUMENT_METHODS);
    res.status(405).end();
});

wordEditingRouter.use((_req, res) => void res.status(404).end());
wordEditingRouter.use(routerErrorHandler("[word-editing]"));
