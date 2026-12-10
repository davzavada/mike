// HTTP layer for document signing: the user's certificates, timestamp
// authority and signature style (Settings > Signing), and the sign /
// timestamp actions on a document. Handlers parse the request, call the
// service and map its typed result onto a response.
//
// Everything that stores, replaces or uses a private key carries the MFA
// step-up guard, like the other secret-bearing settings routes.

import { Router, type Response } from "express";
import { z } from "zod";

import { sendServiceFailure } from "../../lib/serviceResult";
import { createServerSupabase } from "../../lib/supabase";
import { requireAuth, requireMfaIfEnrolled } from "../../middleware/auth";
import { asyncRoute, routerErrorHandler } from "../../middleware/asyncRoute";
import {
    MAX_PKCS12_BYTES,
    MAX_SIGNATURE_NOTE_LENGTH,
    MAX_UNSAVED_PDF_BYTES,
    addCertificate,
    getDocumentPdfForSigning,
    getDocumentSigningState,
    getSigningSettings,
    previewAppearance,
    removeCertificate,
    saveSigningSettings,
    signDocument,
    signUnsavedPdf,
    testTimestampAuthority,
    timestampDocument,
    timestampUnsavedPdf,
    updateCertificate,
    validateDocumentSignatures,
} from "./signing.service";

export const signingRouter = Router();

const INVALID = "Invalid request.";
const base64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/);
const password = z.string().min(1).max(1024);
const idParams = z.object({ id: z.string().uuid() });
const output = z.enum(["version", "copy"]);
const validationQuery = z.object({ version_id: z.string().uuid().optional() });

const certificateBodySchema = z
    .object({
        file_base64: base64.max(Math.ceil(MAX_PKCS12_BYTES / 3) * 4 + 4),
        password: z.string().max(1024),
        label: z.string().max(120).nullable().optional(),
        remember_password: z.boolean().optional(),
    })
    .strict();

const certificatePatchSchema = z
    .object({
        label: z.string().max(120).optional(),
        // A string stores the password, null forgets the stored one.
        password: password.nullable().optional(),
    })
    .strict();

const settingsBodySchema = z
    .object({
        timestamp: z
            .object({
                url: z.string().max(500).nullable(),
                username: z.string().max(200).nullable(),
                password: z.string().max(1024).nullable().optional(),
            })
            .strict()
            .optional(),
        add_timestamp: z.boolean().optional(),
        // Unknown or odd style values fall back to their defaults in the
        // service, so a newer client never breaks an older server.
        style: z.record(z.string(), z.unknown()).optional(),
        image: z.string().max(800_000).nullable().optional(),
    })
    .strict();

const previewBodySchema = z
    .object({
        style: z.record(z.string(), z.unknown()).optional(),
        image: z.string().max(800_000).nullable().optional(),
        width: z.number().min(1).max(2000),
        height: z.number().min(1).max(2000),
        time_zone: z.string().max(64).nullable().optional(),
    })
    .strict();

const fraction = z.number().min(0).max(1);
const signOptionsShape = {
    certificate_id: z.string().uuid(),
    password: password.nullable().optional(),
    // Absent follows the person's signing settings.
    timestamp: z.boolean().optional(),
    placement: z
        .object({
            page: z.number().int().min(1).max(100_000),
            x: fraction,
            y: fraction,
            width: z.number().min(0.02).max(1),
            height: z.number().min(0.01).max(1),
        })
        .strict()
        .nullable()
        .optional(),
    reason: z.string().max(MAX_SIGNATURE_NOTE_LENGTH).nullable().optional(),
    location: z.string().max(MAX_SIGNATURE_NOTE_LENGTH).nullable().optional(),
    time_zone: z.string().max(64).nullable().optional(),
};
const signBodySchema = z.object({ ...signOptionsShape, output }).strict();

// A PDF that is signed and handed back without being stored. A file somewhat
// over the limit still parses, so the service can answer with a sentence
// about its size; the JSON body limit refuses anything larger.
const unsavedPdf = base64.max(Math.ceil((MAX_UNSAVED_PDF_BYTES * 1.5) / 3) * 4);
const signFileBodySchema = z
    .object({ ...signOptionsShape, file_base64: unsavedPdf })
    .strict();
const timestampFileBodySchema = z.object({ file_base64: unsavedPdf }).strict();

/** The body's placement, with its 1-based page, as the service takes it. */
function servicePlacement(
    placement: z.infer<typeof signBodySchema>["placement"],
) {
    return placement
        ? {
              pageIndex: placement.page - 1,
              x: placement.x,
              y: placement.y,
              width: placement.width,
              height: placement.height,
          }
        : null;
}

/** Sends signed bytes that are kept nowhere, so no cache may keep them either. */
function sendUnsavedPdf(res: Response, result: { pdf: Buffer }) {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'attachment; filename="signed.pdf"');
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(result.pdf);
}

const timestampBodySchema = z.object({ output }).strict();

function caller(res: { locals: Record<string, unknown> }) {
    return {
        userId: res.locals.userId as string,
        userEmail: res.locals.userEmail as string | undefined,
    };
}

// GET /signing — certificates (described, never returned), timestamp
// authority and style.
signingRouter.get(
    "/",
    requireAuth,
    asyncRoute(async (_req, res) => {
        const result = await getSigningSettings(
            createServerSupabase(),
            res.locals.userId as string,
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.setHeader("Cache-Control", "private, no-store");
        res.json(result.data);
    }),
);

// PUT /signing/settings
signingRouter.put(
    "/settings",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const parsed = settingsBodySchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ detail: INVALID });
        const result = await saveSigningSettings(
            createServerSupabase(),
            res.locals.userId as string,
            parsed.data as Parameters<typeof saveSigningSettings>[2],
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.setHeader("Cache-Control", "private, no-store");
        res.json(result.data);
    }),
);

// POST /signing/certificates
signingRouter.post(
    "/certificates",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const parsed = certificateBodySchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ detail: INVALID });
        const result = await addCertificate(
            createServerSupabase(),
            res.locals.userId as string,
            {
                file: Buffer.from(parsed.data.file_base64, "base64"),
                password: parsed.data.password,
                label: parsed.data.label ?? null,
                rememberPassword: parsed.data.remember_password === true,
            },
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.status(201).json(result.data);
    }),
);

// PATCH /signing/certificates/:id
signingRouter.patch(
    "/certificates/:id",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        const parsed = certificatePatchSchema.safeParse(req.body);
        if (!params.success || !parsed.success)
            return void res.status(400).json({ detail: INVALID });
        const result = await updateCertificate(
            createServerSupabase(),
            res.locals.userId as string,
            params.data.id,
            parsed.data,
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.json(result.data);
    }),
);

// DELETE /signing/certificates/:id
signingRouter.delete(
    "/certificates/:id",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return void res.status(400).json({ detail: INVALID });
        const result = await removeCertificate(
            createServerSupabase(),
            res.locals.userId as string,
            params.data.id,
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.status(204).end();
    }),
);

// POST /signing/timestamp/test — one real request to the configured authority.
signingRouter.post(
    "/timestamp/test",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (_req, res) => {
        const result = await testTimestampAuthority(
            createServerSupabase(),
            res.locals.userId as string,
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.json(result.data);
    }),
);

// POST /signing/preview — the visible signature as a one-page PDF.
signingRouter.post(
    "/preview",
    requireAuth,
    asyncRoute(async (req, res) => {
        const parsed = previewBodySchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ detail: INVALID });
        const result = await previewAppearance(
            createServerSupabase(),
            res.locals.userId as string,
            {
                style: parsed.data.style,
                image: parsed.data.image,
                width: parsed.data.width,
                height: parsed.data.height,
                timeZone: parsed.data.time_zone ?? null,
            },
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.setHeader("Cache-Control", "private, no-store");
        res.json(result.data);
    }),
);

// GET /signing/documents/:id — can it be signed, and what it already carries.
signingRouter.get(
    "/documents/:id",
    requireAuth,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return void res.status(400).json({ detail: INVALID });
        const result = await getDocumentSigningState(
            createServerSupabase(),
            caller(res),
            params.data.id,
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.setHeader("Cache-Control", "private, no-store");
        res.json(result.data);
    }),
);

// GET /signing/documents/:id/pdf — the PDF a signature would be put on.
signingRouter.get(
    "/documents/:id/pdf",
    requireAuth,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        if (!params.success) return void res.status(400).json({ detail: INVALID });
        const result = await getDocumentPdfForSigning(
            createServerSupabase(),
            caller(res),
            params.data.id,
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.send(result.data.pdf);
    }),
);

// GET /signing/documents/:id/validation — are the signatures on a stored
// version valid, who made them and of what kind they are. `version_id`
// picks a version; without it the current one is checked.
signingRouter.get(
    "/documents/:id/validation",
    requireAuth,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        const query = validationQuery.safeParse(req.query);
        if (!params.success || !query.success)
            return void res.status(400).json({ detail: INVALID });
        const result = await validateDocumentSignatures(
            createServerSupabase(),
            caller(res),
            {
                documentId: params.data.id,
                versionId: query.data.version_id ?? null,
            },
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.setHeader("Cache-Control", "private, no-store");
        res.json(result.data);
    }),
);

// POST /signing/documents/:id/sign
signingRouter.post(
    "/documents/:id/sign",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        const parsed = signBodySchema.safeParse(req.body);
        if (!params.success || !parsed.success)
            return void res.status(400).json({ detail: INVALID });
        const result = await signDocument(createServerSupabase(), caller(res), {
            documentId: params.data.id,
            certificateId: parsed.data.certificate_id,
            password: parsed.data.password ?? null,
            timestamp: parsed.data.timestamp ?? null,
            placement: servicePlacement(parsed.data.placement),
            reason: parsed.data.reason?.trim() || null,
            location: parsed.data.location?.trim() || null,
            output: parsed.data.output,
            timeZone: parsed.data.time_zone ?? null,
        });
        if (!result.ok) return void sendServiceFailure(res, result);
        res.json(result.data);
    }),
);

// POST /signing/documents/:id/timestamp — a document timestamp, no signature.
signingRouter.post(
    "/documents/:id/timestamp",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const params = idParams.safeParse(req.params);
        const parsed = timestampBodySchema.safeParse(req.body);
        if (!params.success || !parsed.success)
            return void res.status(400).json({ detail: INVALID });
        const result = await timestampDocument(
            createServerSupabase(),
            caller(res),
            { documentId: params.data.id, output: parsed.data.output },
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        res.json(result.data);
    }),
);

// POST /signing/files/sign — signs a PDF from the caller's computer and
// answers with the signed bytes. Nothing is stored.
signingRouter.post(
    "/files/sign",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const parsed = signFileBodySchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ detail: INVALID });
        const result = await signUnsavedPdf(createServerSupabase(), caller(res), {
            pdf: Buffer.from(parsed.data.file_base64, "base64"),
            certificateId: parsed.data.certificate_id,
            password: parsed.data.password ?? null,
            timestamp: parsed.data.timestamp ?? null,
            placement: servicePlacement(parsed.data.placement),
            reason: parsed.data.reason?.trim() || null,
            location: parsed.data.location?.trim() || null,
            timeZone: parsed.data.time_zone ?? null,
        });
        if (!result.ok) return void sendServiceFailure(res, result);
        sendUnsavedPdf(res, result.data);
    }),
);

// POST /signing/files/timestamp — a document timestamp on such a PDF.
signingRouter.post(
    "/files/timestamp",
    requireAuth,
    requireMfaIfEnrolled,
    asyncRoute(async (req, res) => {
        const parsed = timestampFileBodySchema.safeParse(req.body);
        if (!parsed.success) return void res.status(400).json({ detail: INVALID });
        const result = await timestampUnsavedPdf(
            createServerSupabase(),
            caller(res),
            { pdf: Buffer.from(parsed.data.file_base64, "base64") },
        );
        if (!result.ok) return void sendServiceFailure(res, result);
        sendUnsavedPdf(res, result.data);
    }),
);

signingRouter.use(routerErrorHandler("[signing]"));
