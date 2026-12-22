// Tracked-change (assistant edit) operations: accepting / rejecting an
// individual edit in the active DOCX, or in the open assistant draft the edit
// was written into.

import { randomUUID } from "node:crypto";
import { downloadFile, uploadFile, deleteFileBestEffort, versionStorageKey } from "../../lib/storage";
import { resolveTrackedChange } from "../../lib/docxTrackedChanges";
import { buildDownloadUrl } from "../../lib/downloadTokens";
import { contentSha256, loadActiveVersion } from "../../lib/documentVersions";
import { ensureDocAccess } from "../../lib/access";
import {
    can,
    DOCUMENT_EDIT_FORBIDDEN,
    DOCUMENT_LOCKED,
} from "../../lib/permissions";
import { DOCUMENT_IN_WORD, reservedInWord } from "../../lib/wordReservations";
import { downloadFilenameForVersion, type Db } from "./documents.shared";
import { updateDocumentVersion } from "./documents.lifecycle";
// devLog comes from lib/chat/types (a leaf file — importing the whole chat
// barrel here just for a logger would be a heavy dependency edge).
import { devLog } from "../../lib/log";

// ---------------------------------------------------------------------------
// Accept / reject a tracked-change edit
// ---------------------------------------------------------------------------

type ResolveEditResult =
    | { ok: true; body: Record<string, unknown> }
    | { ok: false; detail: string; status?: number; error?: unknown };

// Each lost swap means exactly one competing review landed, so N reviews fired
// together need up to N attempts. Five covers a burst of clicks; the short,
// jittered pause keeps the losers from retrying in step with each other
// (the same shape as Kubernetes client-go's retry.DefaultRetry).
const RESOLVE_ATTEMPTS = 5;
const RETRY_PAUSE_MS = 15;
const VERSION_CONFLICT = {
    ok: false,
    status: 409,
    detail: "This document changed. Reopen the latest version and try again.",
} as const;

export async function resolveEdit(
    mode: "accept" | "reject",
    documentId: string,
    editId: string,
    userId: string,
    userEmail: string | undefined,
    db: Db,
): Promise<ResolveEditResult> {
    // Another card may have won the byte swap. Re-read the edit and bytes,
    // but only redo a change that still exists: a competing accept/reject
    // can remove it before its separate status write becomes visible.
    for (let attempt = 1; attempt <= RESOLVE_ATTEMPTS; attempt++) {
        const result = await resolveEditOnce(mode, documentId, editId, userId, userEmail, db, attempt > 1);
        if (result !== "retry") return result;
        if (attempt < RESOLVE_ATTEMPTS) {
            await new Promise((resolve) =>
                setTimeout(resolve, RETRY_PAUSE_MS * attempt * (0.5 + Math.random())),
            );
        }
    }
    return VERSION_CONFLICT;
}

async function resolveEditOnce(
    mode: "accept" | "reject",
    documentId: string,
    editId: string,
    userId: string,
    userEmail: string | undefined,
    db: Db,
    retrying: boolean,
): Promise<ResolveEditResult | "retry"> {
    devLog(`[edit-resolution] incoming ${mode}`, {
        userId,
        documentId,
        editId,
    });

    const { data: edit, error: editErr } = await db
        .from("document_edits")
        .select("id, document_id, version_id, change_id, del_w_id, ins_w_id, status")
        .eq("id", editId)
        .eq("document_id", documentId)
        .single();
    devLog(`[edit-resolution] fetched edit row`, { edit, editErr });
    if (!edit) {
        devLog(`[edit-resolution] edit not found, returning 404`);
        return { ok: false, detail: "Edit not found" };
    }
    // Idempotent: if the edit is already resolved, return the current doc
    // state so stale UI (e.g. an old chat reloaded in a new session) can
    // reconcile without throwing.
    if (edit.status !== "pending") {
        devLog(`[edit-resolution] edit already resolved`, {
            editId,
            status: edit.status,
        });
        const { data: doc } = await db
            .from("documents")
            .select("current_version_id, user_id, project_id, org_id, workflow_id")
            .eq("id", documentId)
            .single();
        if (!doc) {
            devLog(`[edit-resolution] doc not found for resolved edit`);
            return { ok: false, detail: "Document not found" };
        }
        const accessResolved = await ensureDocAccess(doc, userId, userEmail, db);
        if (!accessResolved.ok) {
            devLog(`[edit-resolution] doc access denied for resolved edit`);
            return { ok: false, detail: "Document not found" };
        }
        const draftForResolved = await editDraftTarget(db, documentId, edit.version_id, doc.current_version_id);
        const activeForResolved = draftForResolved.kind === "draft"
            ? await loadActiveVersion(documentId, db, draftForResolved.versionId)
            : await loadActiveVersion(documentId, db);
        const payload = {
            ok: true,
            already_resolved: true,
            status: edit.status,
            version_id: draftForResolved.kind === "draft"
                ? draftForResolved.versionId
                : (doc.current_version_id ?? null),
            download_url: activeForResolved
                ? buildDownloadUrl(
                      activeForResolved.storage_path,
                      downloadFilenameForVersion(
                          activeForResolved.filename,
                          activeForResolved.version_number,
                          activeForResolved.source === "assistant_edit",
                      ),
                  )
                : null,
            remaining_pending: 0,
        };
        devLog(`[edit-resolution] returning already-resolved payload`, payload);
        return { ok: true, body: payload };
    }

    const { data: doc, error: docErr } = await db
        .from("documents")
        .select("id, current_version_id, user_id, project_id, org_id, workflow_id, locked_at")
        .eq("id", documentId)
        .single();
    devLog(`[edit-resolution] fetched doc`, { doc, docErr });
    if (!doc) return { ok: false, detail: "Document not found" };
    const access = await ensureDocAccess(doc, userId, userEmail, db);
    // Resolving an edit rewrites the version's bytes, so read access is not
    // enough. A stranger still gets 404; a Viewer who can open the document
    // is told why instead of being told it is missing.
    if (!access.ok) return { ok: false, detail: "Document not found" };
    if (!can(access.projectRole, "content.edit"))
        return { ok: false, status: 403, detail: DOCUMENT_EDIT_FORBIDDEN };

    // An edit written into an open assistant draft is resolved in the draft;
    // every other edit in the active version, as before.
    const target = await editDraftTarget(db, documentId, edit.version_id, doc.current_version_id);
    if (target.kind === "closed")
        return {
            ok: false,
            status: 409,
            detail: "This draft was already saved or discarded.",
        };
    // Accepting or rejecting a change in the active version rewrites the
    // document. In an open draft it does not: the draft can still be saved
    // as a new document while the original stays locked.
    if (target.kind !== "draft" && doc.locked_at)
        return { ok: false, status: 403, detail: DOCUMENT_LOCKED };
    if (target.kind !== "draft" && (await reservedInWord(db, [documentId])))
        return { ok: false, status: 403, detail: DOCUMENT_IN_WORD };
    const active = target.kind === "draft"
        ? await loadActiveVersion(documentId, db, target.versionId)
        : await loadActiveVersion(documentId, db);
    if (target.kind === "draft" && !active)
        return {
            ok: false,
            status: 409,
            detail: "This draft was already saved or discarded.",
        };
    const resolvedVersionId = target.kind === "draft" ? target.versionId : doc.current_version_id;
    const latestPath = active?.storage_path ?? null;
    devLog(`[edit-resolution] resolved latestPath`, {
        latestPath,
        current_version_id: doc.current_version_id,
    });
    if (!active || !latestPath) return { ok: false, detail: "No file to edit" };

    const raw = await downloadFile(latestPath);
    devLog(`[edit-resolution] downloaded bytes`, {
        byteLength: raw?.byteLength ?? 0,
    });
    if (!raw) return { ok: false, detail: "Document bytes not available" };

    // A formatting change spans many paragraphs: ins_w_id lists their w:ids.
    const wIds = [edit.del_w_id, edit.ins_w_id]
        .flatMap((v) => (typeof v === "string" ? v.split(",") : []))
        .filter((v) => v.length > 0);
    const { bytes: resolvedBytes, found } = await resolveTrackedChange(
        Buffer.from(raw),
        wIds,
        mode,
    );
    devLog(`[edit-resolution] resolveTrackedChange result`, {
        mode,
        change_id: edit.change_id,
        wIds,
        found,
        resolvedByteLength: resolvedBytes?.byteLength ?? 0,
    });
    if (!found) {
        // The winner may have made the opposite decision. A missing change
        // cannot establish our requested outcome; leave its status alone.
        if (retrying) return VERSION_CONFLICT;
        devLog(
            `[edit-resolution] change_id not found in docx — updating status only`,
        );
        // Still update DB status so the UI reflects the decision — the change
        // may have been auto-consumed by a previous accept/reject pass.
        const { error: updErr } = await db
            .from("document_edits")
            .update({ status: mode === "accept" ? "accepted" : "rejected", resolved_at: new Date().toISOString() })
            .eq("id", editId);
        devLog(`[edit-resolution] status-only update`, { updErr });
        const payload = {
            ok: true,
            version_id: resolvedVersionId,
            download_url: buildDownloadUrl(
                latestPath,
                downloadFilenameForVersion(
                    active?.filename,
                    active?.version_number ?? null,
                    active?.source === "assistant_edit",
                ),
            ),
            remaining_pending: 0,
        };
        devLog(`[edit-resolution] returning not-found payload`, payload);
        return { ok: true, body: payload };
    }

    // Write immutable bytes first, then atomically swap the path/hash. An
    // editor save or another review action can win the same comparison, but
    // cannot overwrite an object already referenced by the winning update.
    const ab = resolvedBytes.buffer.slice(
        resolvedBytes.byteOffset,
        resolvedBytes.byteOffset + resolvedBytes.byteLength,
    ) as ArrayBuffer;
    const nextPath = versionStorageKey(userId, documentId, randomUUID(), active?.filename || "document.docx");
    await uploadFile(nextPath, ab, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    const { data: updated, error: versionErr } = await updateDocumentVersion(
        db,
        documentId,
        active.id,
        {
            storage_path: nextPath,
            content_sha256: contentSha256(ab),
            pdf_storage_path: null,
            size_bytes: ab.byteLength,
        },
        { expectedStoragePath: latestPath },
    );
    if (versionErr || !updated) {
        // A definite comparison miss left the new object unreferenced. On a
        // database error the commit outcome may be unknown, so retain it.
        if (!versionErr) await deleteFileBestEffort(nextPath, "edit-resolution-conflict");
        return versionErr
            ? { ok: false, detail: "Failed to resolve edit", error: versionErr }
            : "retry";
    }

    const { error: statusErr } = await db
        .from("document_edits")
        .update({
            status: mode === "accept" ? "accepted" : "rejected",
            resolved_at: new Date().toISOString(),
        })
        .eq("id", editId);
    devLog(`[edit-resolution] updated document_edits status`, {
        editId,
        newStatus: mode === "accept" ? "accepted" : "rejected",
        statusErr,
    });
    let pendingQuery = db
        .from("document_edits")
        .select("id", { count: "exact", head: true })
        .eq("document_id", documentId);
    // A draft's card counts only the changes still pending in that draft.
    if (target.kind === "draft") pendingQuery = pendingQuery.eq("version_id", target.versionId);
    const { count: remainingPending } = await pendingQuery.eq("status", "pending");
    devLog(`[edit-resolution] remaining pending count`, { remainingPending });

    const payload = {
        ok: true,
        version_id: resolvedVersionId,
        download_url: buildDownloadUrl(
            nextPath,
            downloadFilenameForVersion(
                active?.filename,
                active?.version_number ?? null,
                active?.source === "assistant_edit",
            ),
        ),
        remaining_pending: remainingPending ?? 0,
    };
    devLog(`[edit-resolution] returning success payload`, payload);
    return { ok: true, body: payload };
}

/**
 * Which version an edit is resolved in. Only an edit whose own version is an
 * assistant draft is resolved there ("draft"), or refused once that draft was
 * saved as a new document or discarded ("closed"). Every other edit, including
 * one from a draft that has since replaced the document, is resolved in the
 * active version as before ("active"). Edits of the current version, and rows
 * from before edits recorded their version, cost no extra query.
 */
async function editDraftTarget(
    db: Db,
    documentId: string,
    versionId: string | null | undefined,
    currentVersionId: string | null | undefined,
): Promise<{ kind: "active" } | { kind: "draft"; versionId: string } | { kind: "closed" }> {
    if (!versionId || versionId === currentVersionId) return { kind: "active" };
    const { data } = await db
        .from("document_versions")
        .select("id, is_draft, deleted_at")
        .eq("id", versionId)
        .eq("document_id", documentId)
        .maybeSingle();
    const row = data as { is_draft?: boolean; deleted_at?: string | null } | null;
    if (!row?.is_draft) return { kind: "active" };
    return row.deleted_at ? { kind: "closed" } : { kind: "draft", versionId };
}
