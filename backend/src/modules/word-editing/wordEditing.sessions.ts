// One person editing one document in desktop Word.
//
// A document_word_sessions row stands behind the link Word opens. It says who
// opened which document, what a save should do (write into the current version
// or start a new one), what content Word last saw, and whether Word holds the
// document right now. Whether the person may still read or change the document
// is asked again on every request, never remembered here.
//
// Two rules keep other people's work safe. Only one session at a time holds a
// document, and while it does, the rest of the app refuses changes to it
// (lib/wordReservations). And a save overwrites only content this Word has
// seen: when the document changed in the meantime, say after the computer
// slept through its reservation, the save becomes a new version instead.

import { createHash, randomUUID } from "node:crypto";
import { ensureDocAccess } from "../../lib/access";
import { recordAudit } from "../../lib/audit";
import { contentTypeForDocumentType } from "../../lib/documentTypes";
import { contentSha256 } from "../../lib/documentVersions";
import { signWordSession, verifyWordSession } from "../../lib/downloadTokens";
import { withExtractionRequest } from "../../lib/extraction/isolated";
import { DOCUMENT_EDIT_FORBIDDEN, can } from "../../lib/permissions";
import {
    failure,
    internalFailure,
    ok,
    type ServiceResult,
} from "../../lib/serviceResult";
import {
    deleteFileBestEffort,
    downloadFile,
    headFile,
    uploadFile,
    versionStorageKey,
} from "../../lib/storage";
import type { Db } from "../../lib/supabase";
import { loadCreatorProfiles } from "../../lib/userLookup";
import { loadWordReservations } from "../../lib/wordReservations";
import {
    createDocumentVersion,
    updateDocumentVersion,
} from "../documents/documents.service";
import { LOCK_SECONDS, type DavLock, type DavResource } from "./wordEditing.dav";

export type WordEditMode = "same_version" | "new_version";

export function isWordEditMode(value: unknown): value is WordEditMode {
    return value === "same_version" || value === "new_version";
}

const DOCX_TYPE = contentTypeForDocumentType("docx");
const HOUR = 3_600_000;
/** How long a link lives after Word last used it: a computer may sleep over holidays. */
const LINK_LIFETIME_MS = 7 * 24 * HOUR;
/** And after Word closed the document: long enough to reopen it from Word. */
const CLOSED_LINK_LIFETIME_MS = 12 * HOUR;
const UNIQUE_VIOLATION = "23505";

type SessionRow = {
    id: string;
    document_id: string;
    user_id: string;
    mode: WordEditMode;
    file_name: string;
    base_version_id: string | null;
    base_storage_path: string | null;
    saved_version_id: string | null;
    lock_token: string | null;
    lock_owner: string | null;
    locked_at: string | null;
    lock_expires_at: string | null;
    expires_at: string;
};
const SESSION_COLUMNS =
    "id, document_id, user_id, mode, file_name, base_version_id, base_storage_path, saved_version_id, lock_token, lock_owner, locked_at, lock_expires_at, expires_at";

type DocumentRow = {
    id: string;
    user_id: string | null;
    project_id: string | null;
    org_id: string | null;
    workflow_id: string | null;
    current_version_id: string | null;
    archived_at: string | null;
    locked_at: string | null;
};

type VersionRow = {
    id: string;
    storage_path: string;
    filename: string | null;
    file_type: string | null;
    size_bytes: number | null;
    content_sha256: string | null;
    created_at: string;
};

/** A verified request from Word: the session, and the document as it is now. */
export type WordSession = {
    row: SessionRow;
    document: DocumentRow;
    version: VersionRow;
    canEdit: boolean;
    userEmail: string | undefined;
};

const inFuture = (time: string | null) => !!time && Date.parse(time) > Date.now();
const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
const isHeld = (row: SessionRow) => inFuture(row.lock_expires_at);

/**
 * Where Word finds the documents: through the add-in's host, which passes
 * WebDAV methods on. The web app's own host refuses them. Null when this
 * deployment has no such host, and then there is no editing in Word.
 */
export function wordEditBaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
    const host = env.WORD_ADDIN_URL?.trim();
    if (!host) return null;
    try {
        return `${new URL(host).origin}/api/word-edit`;
    } catch {
        return null;
    }
}

/**
 * The name Word shows in its title bar, safe in an address and short enough:
 * Word refuses to open an address over about 255 characters, and an accented
 * letter takes six of them.
 */
export function wordFileName(filename: string | null): string {
    const stem = (filename ?? "")
        .normalize("NFC")
        .replace(/\.docx$/i, "")
        .replace(/[\\/:*?"<>|#%&{}~\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    let short = "";
    for (const character of stem) {
        // A lone half of a surrogate pair has no encoding.
        if (/^[\ud800-\udfff]$/.test(character)) continue;
        if (encodeURIComponent(short + character).length > 130) break;
        short += character;
    }
    return `${short.replace(/[. ]+$/, "") || "Dokument"}.docx`;
}

async function loadDocument(
    db: Db,
    documentId: string,
    userId: string,
    userEmail: string | undefined,
): Promise<{ document: DocumentRow; version: VersionRow; canEdit: boolean } | null> {
    const { data, error } = await db
        .from("documents")
        .select(
            "id, user_id, project_id, org_id, workflow_id, current_version_id, archived_at, locked_at",
        )
        .eq("id", documentId)
        .maybeSingle();
    if (error) throw error;
    const document = data as DocumentRow | null;
    if (!document || document.archived_at || !document.current_version_id) return null;
    const access = await ensureDocAccess(document, userId, userEmail, db);
    if (!access.ok) return null;
    const { data: current, error: versionError } = await db
        .from("document_versions")
        .select("id, storage_path, filename, file_type, size_bytes, content_sha256, created_at")
        .eq("id", document.current_version_id)
        .eq("document_id", documentId)
        .is("deleted_at", null)
        .maybeSingle();
    if (versionError) throw versionError;
    const version = current as VersionRow | null;
    if (!version?.storage_path) return null;
    return {
        document,
        version,
        canEdit: can(access.projectRole, "content.edit"),
    };
}

export type OpenedInWord = {
    url: string;
    /** False: Word gets the document to read only. */
    editable: boolean;
};

/**
 * Give a person the link desktop Word opens a document under. Their live link
 * to the same document is reused, so a second double click brings the open
 * window forward instead of opening the file twice.
 */
export async function openInWord(
    db: Db,
    args: {
        documentId: string;
        userId: string;
        userEmail: string | undefined;
        mode: WordEditMode;
    },
): Promise<ServiceResult<OpenedInWord>> {
    const base = wordEditBaseUrl();
    if (!base)
        return failure("unavailable", "Editing in Word is not set up on this server.");
    const loaded = await loadDocument(db, args.documentId, args.userId, args.userEmail);
    if (!loaded) return failure("not_found", "Document not found");
    if (loaded.version.file_type !== "docx")
        return failure("validation", "Only Word documents (.docx) can be opened in Word.");

    // Links nobody can use any more, whoever they belonged to.
    const { error: cleanupError } = await db
        .from("document_word_sessions")
        .delete()
        .lt("expires_at", new Date().toISOString());
    if (cleanupError) return internalFailure(cleanupError);

    const fileName = wordFileName(loaded.version.filename);
    // A second pass only when two double clicks created the row at once.
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const { data, error } = await db
            .from("document_word_sessions")
            .select(SESSION_COLUMNS)
            .eq("document_id", args.documentId)
            .eq("user_id", args.userId)
            .maybeSingle();
        if (error) return internalFailure(error);
        const existing = data as SessionRow | null;
        const patch: Partial<SessionRow> = {
            mode: args.mode,
            expires_at: fromNow(LINK_LIFETIME_MS),
        };
        // An open Word keeps the address it has, and the version it writes to
        // unless the person asked for the other kind of saving.
        if (!existing || !isHeld(existing)) patch.file_name = fileName;
        if (existing && (!isHeld(existing) || existing.mode !== args.mode))
            patch.saved_version_id = null;
        const written = existing
            ? await db
                  .from("document_word_sessions")
                  .update(patch)
                  .eq("id", existing.id)
                  .select(SESSION_COLUMNS)
                  .maybeSingle()
            : await db
                  .from("document_word_sessions")
                  .insert({ ...patch, document_id: args.documentId, user_id: args.userId })
                  .select(SESSION_COLUMNS)
                  .maybeSingle();
        if (written.error) {
            if (written.error.code === UNIQUE_VIOLATION) continue;
            return internalFailure(written.error);
        }
        const row = written.data as SessionRow | null;
        if (!row) continue;
        const holder = (await loadWordReservations(db, [args.documentId])).get(args.documentId);
        return ok({
            url: `${base}/${signWordSession(row.id)}/${encodeURIComponent(row.file_name)}`,
            editable:
                loaded.canEdit &&
                !loaded.document.locked_at &&
                (!holder || holder.session_id === row.id),
        });
    }
    return internalFailure(new Error("word_session_not_created"));
}

/**
 * Cancel a reservation left behind, by anyone who may edit the document. The
 * other person's Word is not closed; what it saves later is kept under the
 * usual rule, as a new version once the document has changed.
 */
export async function cancelWordReservation(
    db: Db,
    args: { documentId: string; userId: string; userEmail: string | undefined },
): Promise<ServiceResult<{ id: string }>> {
    const loaded = await loadDocument(db, args.documentId, args.userId, args.userEmail);
    if (!loaded) return failure("not_found", "Document not found");
    if (!loaded.canEdit) return failure("forbidden", DOCUMENT_EDIT_FORBIDDEN);
    const { data, error } = await db
        .from("document_word_sessions")
        .update({ lock_expires_at: null, lock_token: null })
        .eq("document_id", args.documentId)
        .not("lock_expires_at", "is", null)
        .select("id, user_id");
    if (error) return internalFailure(error);
    if (data?.length) await audit(db, "document.word_released", loaded, args);
    return ok({ id: args.documentId });
}

function audit(
    db: Db,
    action: "document.edited_in_word" | "document.word_released",
    { document, version }: { document: DocumentRow; version: VersionRow },
    actor: { userId: string; userEmail: string | undefined },
) {
    return recordAudit(db, {
        userId: actor.userId,
        userEmail: actor.userEmail,
        action,
        orgId: document.org_id,
        title: version.filename,
        surface: document.project_id ? "project" : "assistant",
        projectId: document.project_id,
        documentId: document.id,
    });
}

// ---------------------------------------------------------------------------
// What Word asks over WebDAV
// ---------------------------------------------------------------------------

/** Null for a link that is wrong, expired, or no longer allowed to its owner. */
export async function resolveWordSession(
    db: Db,
    token: string,
    name: string,
): Promise<WordSession | null> {
    const id = verifyWordSession(token);
    if (!id) return null;
    const { data, error } = await db
        .from("document_word_sessions")
        .select(SESSION_COLUMNS)
        .eq("id", id)
        .maybeSingle();
    if (error) throw error;
    const row = data as SessionRow | null;
    if (!row || !inFuture(row.expires_at)) return null;
    // macOS may send an accented name decomposed.
    if (name.normalize("NFC") !== row.file_name.normalize("NFC")) return null;
    const people = await loadCreatorProfiles(db, [row]);
    const userEmail = people.get(row.user_id)?.email ?? undefined;
    const loaded = await loadDocument(db, row.document_id, row.user_id, userEmail);
    if (!loaded || loaded.version.file_type !== "docx") return null;
    return {
        ...loaded,
        row,
        userEmail,
        canEdit: loaded.canEdit && !loaded.document.locked_at,
    };
}

/** Every write stores a new object, so its path identifies the content. */
function etagOf(version: { storage_path: string }): string {
    const hash = createHash("sha256").update(version.storage_path).digest("hex");
    return `"${hash.slice(0, 32)}"`;
}

function lockOf(row: SessionRow): DavLock | null {
    return isHeld(row) && row.lock_token
        ? {
              token: row.lock_token,
              owner: row.lock_owner ?? "",
              expiresAt: Date.parse(row.lock_expires_at!),
          }
        : null;
}

export async function describeSession(
    session: WordSession,
    href: string,
): Promise<DavResource> {
    const { row, version } = session;
    const size =
        version.size_bytes ?? (await headFile(version.storage_path))?.size ?? undefined;
    const changed = new Date(version.created_at);
    return {
        href,
        name: row.file_name,
        folder: false,
        contentType: DOCX_TYPE,
        size,
        etag: etagOf(version),
        createdAt: changed,
        modifiedAt: changed,
        lock: lockOf(row),
    };
}

async function patchSession(
    db: Db,
    session: WordSession,
    patch: Partial<SessionRow>,
): Promise<void> {
    const { error } = await db
        .from("document_word_sessions")
        .update(patch)
        .eq("id", session.row.id);
    if (error) throw error;
    Object.assign(session.row, patch);
}

/** Word has the current content, freshly read or in its own cache. */
export async function noteContentSeen(db: Db, session: WordSession): Promise<void> {
    const { row, version } = session;
    if (
        row.base_version_id === version.id &&
        row.base_storage_path === version.storage_path
    )
        return;
    await patchSession(db, session, {
        base_version_id: version.id,
        base_storage_path: version.storage_path,
    });
}

export async function readContent(session: WordSession): Promise<Buffer | null> {
    const bytes = await downloadFile(session.version.storage_path);
    return bytes ? Buffer.from(bytes) : null;
}

/** Take the document unless another session holds it. */
async function hold(
    db: Db,
    session: WordSession,
    lock: { lock_token: string; lock_owner: string | null },
): Promise<boolean> {
    const now = new Date().toISOString();
    // A reservation that ran out still occupies the unique index.
    const { error: clearError } = await db
        .from("document_word_sessions")
        .update({ lock_expires_at: null })
        .eq("document_id", session.row.document_id)
        .lt("lock_expires_at", now);
    if (clearError) throw clearError;
    const patch = {
        ...lock,
        locked_at: now,
        lock_expires_at: fromNow(LOCK_SECONDS * 1000),
        expires_at: fromNow(LINK_LIFETIME_MS),
    };
    const { data, error } = await db
        .from("document_word_sessions")
        .update(patch)
        .eq("id", session.row.id)
        .is("lock_expires_at", null)
        .select("id")
        .maybeSingle();
    if (error) {
        if (error.code === UNIQUE_VIOLATION) return false;
        throw error;
    }
    if (!data) return false;
    Object.assign(session.row, patch);
    return true;
}

const extended = () => ({
    lock_expires_at: fromNow(LOCK_SECONDS * 1000),
    expires_at: fromNow(LINK_LIFETIME_MS),
});

/** Word opens the document for editing. */
export async function lockSession(
    db: Db,
    session: WordSession,
    owner: string,
): Promise<"locked" | "forbidden" | "held"> {
    if (!session.canEdit) return "forbidden";
    if (isHeld(session.row)) {
        // The same person on the same link, back after Word crashed: they get
        // the reservation they already have rather than wait it out.
        if ((session.row.lock_owner ?? "") !== owner) return "held";
        await patchSession(db, session, extended());
        return "locked";
    }
    const held = await hold(db, session, {
        lock_token: `opaquelocktoken:${randomUUID()}`,
        lock_owner: owner,
    });
    return held ? "locked" : "held";
}

/**
 * Word keeps the document open. A reservation that ran out while the computer
 * slept comes back as long as nobody else took the document.
 */
export async function refreshLock(
    db: Db,
    session: WordSession,
    tokens: string[],
): Promise<boolean> {
    const { lock_token, lock_owner } = session.row;
    if (!session.canEdit || !lock_token || !tokens.includes(lock_token)) return false;
    if (isHeld(session.row)) {
        await patchSession(db, session, extended());
        return true;
    }
    return hold(db, session, { lock_token, lock_owner });
}

/** Word closed the document. The token stays, for a refresh that comes late. */
export async function unlockSession(
    db: Db,
    session: WordSession,
    tokens: string[],
): Promise<boolean> {
    const { lock_token } = session.row;
    if (!lock_token || !tokens.includes(lock_token)) return false;
    await patchSession(db, session, {
        lock_expires_at: null,
        expires_at: fromNow(CLOSED_LINK_LIFETIME_MS),
    });
    return true;
}

export type SaveOutcome =
    | { kind: "saved" | "unchanged"; etag: string; modifiedAt: Date }
    | { kind: "forbidden" | "held" | "changed" | "invalid" };

async function isWordDocument(bytes: Buffer): Promise<boolean> {
    const result = await withExtractionRequest((extract) =>
        extract(
            "validateDocxPackage",
            bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength,
            ) as ArrayBuffer,
        ),
    );
    return result.valid === true;
}

/** Word saved. */
export async function saveFromWord(
    db: Db,
    session: WordSession,
    bytes: Buffer,
    options: { tokens: string[]; ifMatch?: string },
): Promise<SaveOutcome> {
    const { row, document, version } = session;
    if (!session.canEdit) return { kind: "forbidden" };
    if (isHeld(row)) {
        if (!row.lock_token || !options.tokens.includes(row.lock_token))
            return { kind: "held" };
    } else if ((await loadWordReservations(db, [document.id])).size) {
        return { kind: "held" };
    }
    const { ifMatch } = options;
    if (ifMatch && ifMatch !== "*" && !ifMatch.includes(etagOf(version)))
        return { kind: "changed" };

    const sha256 = contentSha256(bytes);
    if (sha256 === version.content_sha256) {
        await noteContentSeen(db, session);
        return {
            kind: "unchanged",
            etag: etagOf(version),
            modifiedAt: new Date(version.created_at),
        };
    }
    if (!(await isWordDocument(bytes))) return { kind: "invalid" };

    const filename = version.filename?.trim() || row.file_name;
    const storagePath = versionStorageKey(
        row.user_id,
        document.id,
        randomUUID().replace(/-/g, ""),
        filename,
    );
    await uploadFile(
        storagePath,
        bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer,
        DOCX_TYPE,
    );
    const savedAt = new Date();
    const content = {
        storage_path: storagePath,
        // Like a save from the web editor: the PDF is made when needed.
        pdf_storage_path: null,
        file_type: "docx",
        size_bytes: bytes.length,
        page_count: null,
        textless_page_count: null,
        content_sha256: sha256,
    };
    const seen =
        row.base_version_id === version.id &&
        row.base_storage_path === version.storage_path;
    const overwrite =
        seen && (row.mode === "same_version" || row.saved_version_id === version.id);
    try {
        let versionId: string | null = null;
        if (overwrite) {
            const updated = await updateDocumentVersion(
                db,
                document.id,
                version.id,
                { ...content, created_at: savedAt.toISOString() },
                { expectedStoragePath: version.storage_path },
            );
            if (updated.error) throw updated.error;
            versionId = updated.data ? version.id : null;
        }
        if (!versionId) {
            const created = await createDocumentVersion(db, {
                document_id: document.id,
                source: "user_upload",
                filename,
                ...content,
            });
            if (created.error || !created.data)
                throw created.error ?? new Error("word_version_not_created");
            versionId = created.data.id;
        }
        const first = !row.saved_version_id;
        await patchSession(db, session, {
            base_version_id: versionId,
            base_storage_path: storagePath,
            saved_version_id: versionId,
            expires_at: fromNow(LINK_LIFETIME_MS),
        });
        // One entry for one editing, however many times Word saves in it.
        if (first)
            await audit(db, "document.edited_in_word", session, {
                userId: row.user_id,
                userEmail: session.userEmail,
            });
        return { kind: "saved", etag: etagOf(content), modifiedAt: savedAt };
    } catch (error) {
        const { data: stored } = await db
            .from("document_versions")
            .select("id")
            .eq("storage_path", storagePath)
            .limit(1);
        // Only the object no version refers to is garbage.
        if (stored && !stored.length)
            await deleteFileBestEffort(storagePath, "word-save-failed");
        throw error;
    }
}

