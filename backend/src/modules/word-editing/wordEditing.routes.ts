// HTTP layer of the word-editing trial: a WebDAV endpoint for desktop Word and
// one page that opens the samples and shows what Word did with them.
//
//   /word-edit/<token>/               the trial page
//   /word-edit/<token>/<name>.docx    a sample, over WebDAV
//
// Word carries no session of ours, so the token in the path is the
// authorization, and the router is mounted ahead of the CORS middleware,
// which would otherwise answer Word's OPTIONS itself.

import { randomBytes } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import {
    DOCUMENT_METHODS,
    DOCX_TYPE,
    FOLDER_METHODS,
    LOCK_SECONDS,
    MAX_TRIAL_BYTES,
    isTrialToken,
    lockGranted,
    lockedError,
    multistatus,
    patchAccepted,
    patchedProperties,
    presentedLockTokens,
    requestedLock,
    requestedProperties,
    trialEnabled,
    trialPage,
    wordEditTrial,
} from "./wordEditing.service";

export const wordEditingRouter = Router();

const XML_TYPE = "application/xml; charset=utf-8";

function clientOf(userAgent: string): string {
    const office = /microsoft office|ms ?office|word|office/i.test(userAgent);
    const mac = /mac ?os|macintosh|darwin/i.test(userAgent);
    if (office) return mac ? "Word (Mac)" : "Word (Windows)";
    if (/webdav|miniredir/i.test(userAgent)) return "Windows (WebDAV)";
    return /mozilla/i.test(userAgent) ? "Prohlížeč" : "Neznámý";
}

/** Note the answer once it is out. The token never reaches the record. */
function recorded(target: string) {
    return (req: Request, res: Response, next: NextFunction) => {
        res.once("finish", () => {
            const userAgent = String(req.headers["user-agent"] ?? "").slice(0, 200);
            wordEditTrial.record({
                client: clientOf(userAgent),
                method: req.method,
                target,
                status: res.statusCode,
                note: String(res.locals.wordEditNote ?? ""),
                userAgent,
            });
        });
        next();
    };
}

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

const xmlBody = express.raw({ type: () => true, limit: "64kb" });
const fileBody = express.raw({ type: () => true, limit: MAX_TRIAL_BYTES });

wordEditingRouter.use((_req, res, next) => {
    if (!trialEnabled()) return void res.status(404).json({ detail: "Not found" });
    // Cloudflare caches .docx by default; "private" keeps every copy out of it.
    res.setHeader("Cache-Control", "private, max-age=0, must-revalidate");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
});

// The folder above the token. Word may ask what the server can do before it
// asks for the file; it learns that and nothing else.
wordEditingRouter.options("/", recorded("nad složkou"), (_req, res) =>
    answerOptions(res, "OPTIONS"),
);

wordEditingRouter.use("/:token", (req, res, next) => {
    if (!isTrialToken(req.params.token))
        return void res.status(404).json({ detail: "Not found" });
    next();
});

wordEditingRouter.get("/:token/state", asyncRoute(async (_req, res) => {
    res.json(await wordEditTrial.state());
}));

wordEditingRouter.post("/:token/reset", (_req, res) => {
    wordEditTrial.reset();
    res.status(204).end();
});

wordEditingRouter.post("/:token/:name/release", asyncRoute(async (req, res) => {
    res.status((await wordEditTrial.release(req.params.name)) ? 204 : 404).end();
}));

const FOLDER = "/:token";

wordEditingRouter.get(FOLDER, (req, res) => {
    // The page's links are relative to the folder, so it needs the slash.
    if (!req.originalUrl.split("?")[0].endsWith("/"))
        return void res.redirect(302, `${req.params.token}/`);
    const nonce = randomBytes(16).toString("base64");
    res.setHeader(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; ` +
            "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    res.type("html").send(trialPage(nonce));
});

wordEditingRouter.options(FOLDER, recorded("složka"), (_req, res) =>
    answerOptions(res, FOLDER_METHODS),
);

wordEditingRouter.propfind(FOLDER, recorded("složka"), xmlBody, asyncRoute(async (req, res) => {
    const now = Date.now();
    const href = `${publicPath(req).replace(/\/+$/, "")}/`;
    const started = new Date(now);
    const resources = [
        { href, name: "Mike", folder: true, createdAt: started, modifiedAt: started },
    ];
    if (req.headers.depth !== "0") {
        for (const name of await wordEditTrial.names()) {
            const document = await wordEditTrial.describe(name, href + encodeURIComponent(name));
            if (document) resources.push(document);
        }
    }
    davHeaders(res, FOLDER_METHODS);
    sendXml(res, 207, multistatus(resources, requestedProperties(bodyText(req)), now));
}));

/**
 * The path the client used. The hosts in front of the backend serve it under
 * /api, which is gone from the URL by the time it gets here.
 */
function publicPath(req: Request): string {
    return `/api${req.originalUrl.split("?")[0]}`;
}

const DOCUMENT = "/:token/:name";

wordEditingRouter.all(DOCUMENT, (req, res, next) => {
    recorded(req.params.name.slice(0, 100))(req, res, next);
});

wordEditingRouter.options(DOCUMENT, (_req, res) => answerOptions(res, DOCUMENT_METHODS));

// Express answers HEAD through GET.
wordEditingRouter.get(DOCUMENT, asyncRoute(async (req, res) => {
    const document = await wordEditTrial.read(req.params.name);
    if (!document) return void res.status(404).end();
    davHeaders(res, DOCUMENT_METHODS);
    res.setHeader("Content-Type", DOCX_TYPE);
    res.setHeader("ETag", document.etag);
    res.setHeader("Last-Modified", document.modifiedAt.toUTCString());
    res.setHeader("Content-Length", String(document.bytes.length));
    if (req.fresh) {
        res.removeHeader("Content-Length");
        return void res.status(304).end();
    }
    res.status(200).end(req.method === "HEAD" ? undefined : document.bytes);
}));

wordEditingRouter.propfind(DOCUMENT, xmlBody, asyncRoute(async (req, res) => {
    const document = await wordEditTrial.describe(req.params.name, publicPath(req));
    if (!document) return void res.status(404).end();
    davHeaders(res, DOCUMENT_METHODS);
    sendXml(res, 207, multistatus([document], requestedProperties(bodyText(req)), Date.now()));
}));

wordEditingRouter.proppatch(DOCUMENT, xmlBody, asyncRoute(async (req, res) => {
    if (!(await wordEditTrial.read(req.params.name))) return void res.status(404).end();
    sendXml(res, 207, patchAccepted(publicPath(req), patchedProperties(bodyText(req))));
}));

wordEditingRouter.lock(DOCUMENT, xmlBody, asyncRoute(async (req, res) => {
    const { name } = req.params;
    const href = publicPath(req);
    const asked = `žádá ${String(req.headers.timeout ?? "bez limitu").slice(0, 60)}`;
    if (!(await wordEditTrial.read(name))) return void res.status(404).end();

    const wanted = requestedLock(bodyText(req));
    if (wanted?.shared) {
        res.locals.wordEditNote = "sdílený zámek odmítnut";
        return void res.status(403).end();
    }
    const lock = wanted
        ? await wordEditTrial.lock(
              name,
              wanted.owner,
              clientOf(String(req.headers["user-agent"] ?? "")),
          )
        : await wordEditTrial.refresh(name, presentedLockTokens(req.headers.if as string | undefined));
    if (!lock) {
        res.locals.wordEditNote = wanted ? "už je rezervováno" : "prodloužení bez platného zámku";
        if (wanted) return sendXml(res, 423, lockedError(href));
        return void res.status(412).end();
    }
    res.locals.wordEditNote = `${wanted ? "rezervováno" : "prodlouženo"} na ${LOCK_SECONDS / 60} min, ${asked}`;
    const document = await wordEditTrial.describe(name, href);
    if (!document) return void res.status(404).end();
    davHeaders(res, DOCUMENT_METHODS);
    res.setHeader("Lock-Token", `<${lock.token}>`);
    sendXml(res, 200, lockGranted(document, Date.now()));
}));

wordEditingRouter.unlock(DOCUMENT, asyncRoute(async (req, res) => {
    const released = await wordEditTrial.unlock(
        req.params.name,
        presentedLockTokens(req.headers["lock-token"] as string | undefined),
    );
    res.locals.wordEditNote = released ? "rezervace zrušena" : "zámek nesouhlasí";
    res.status(released ? 204 : 409).end();
}));

wordEditingRouter.put(DOCUMENT, fileBody, asyncRoute(async (req, res) => {
    const { name } = req.params;
    const current = await wordEditTrial.read(name);
    // Word only ever saves over the file it opened; it creates nothing here.
    if (!current) return void res.status(403).end();
    const bytes: unknown = req.body;
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        res.locals.wordEditNote = "prázdný soubor odmítnut";
        return void res.status(400).end();
    }
    const ifMatch = req.headers["if-match"];
    if (ifMatch && ifMatch !== "*" && !ifMatch.includes(current.etag)) {
        res.locals.wordEditNote = "soubor se mezitím změnil";
        return void res.status(412).end();
    }
    const tokens = presentedLockTokens(
        req.headers.if as string | undefined,
        req.headers["lock-token"] as string | undefined,
    );
    const saved = await wordEditTrial.save(name, bytes, tokens);
    if (saved === "missing") return void res.status(404).end();
    if (saved === "locked") {
        res.locals.wordEditNote = "rezervováno někým jiným";
        return sendXml(res, 423, lockedError(publicPath(req)));
    }
    const outcome = {
        new_version: `nová verze ${saved.version}`,
        same_version: `uloženo do verze ${saved.version}`,
        unchanged: "beze změny, žádná nová verze",
    }[saved.outcome];
    res.locals.wordEditNote = `${outcome}, ${bytes.length} B${tokens.length ? "" : ", bez zámku"}`;
    const stored = await wordEditTrial.read(name);
    res.setHeader("ETag", saved.etag);
    if (stored) res.setHeader("Last-Modified", stored.modifiedAt.toUTCString());
    res.status(204).end();
}));

wordEditingRouter.all(DOCUMENT, (_req, res) => {
    res.setHeader("Allow", DOCUMENT_METHODS);
    res.status(405).end();
});

wordEditingRouter.use((_req, res) => void res.status(404).end());
wordEditingRouter.use(routerErrorHandler("[word-editing]"));
