// A lock on a document: while it is set, nothing may change the document.
//
// The lock is one timestamp on the documents row. Every service function
// that changes a document (a new or replaced version, an accepted edit, a
// signature, a rename, a delete) reads it after its permission check and
// refuses with DOCUMENT_LOCKED (documents.access). Reading, downloading, copying and
// filing the document in another folder are not changes.

import { recordAudit } from "../../lib/audit";
import { can, DOCUMENT_EDIT_FORBIDDEN } from "../../lib/permissions";
import {
    failure,
    internalFailure,
    ok,
    type ServiceResult,
} from "../../lib/serviceResult";
import { ensureDocumentAccess } from "./documents.access";
import type { Db } from "./documents.shared";

export const DOCUMENT_UNLOCK_FORBIDDEN =
    "Only the person who locked this document, the person who uploaded it or a project owner can unlock it.";

export type DocumentLock = {
    id: string;
    locked_at: string | null;
    locked_by: string | null;
};

type LockRow = {
    id: string;
    user_id: string | null;
    project_id: string | null;
    org_id?: string | null;
    workflow_id?: string | null;
    current_version_id?: string | null;
    locked_at?: string | null;
    locked_by?: string | null;
};

/**
 * Lock or unlock a document.
 *
 * Anyone who may edit the document may lock it. Unlocking is narrower, so a
 * lock means something among colleagues with the same role: the person who
 * locked it, the person who uploaded it, or an Owner of where it lives.
 * Setting the state it already has succeeds and changes nothing.
 */
export async function setDocumentLock(
    db: Db,
    args: {
        documentId: string;
        userId: string;
        userEmail: string | undefined;
        locked: boolean;
    },
): Promise<ServiceResult<DocumentLock>> {
    const access = await ensureDocumentAccess(
        args.documentId,
        args.userId,
        args.userEmail,
        db,
        {
            select:
                "id, user_id, project_id, org_id, workflow_id, current_version_id, archived_at, locked_at, locked_by",
        },
    );
    if (!access.ok) {
        if (access.kind === "error") return internalFailure(access.error);
        return failure("not_found", "Document not found");
    }
    if (!can(access.projectRole, "content.edit"))
        return failure("forbidden", DOCUMENT_EDIT_FORBIDDEN);

    const doc = access.doc as LockRow;
    const current: DocumentLock = {
        id: doc.id,
        locked_at: doc.locked_at ?? null,
        locked_by: doc.locked_by ?? null,
    };
    if (!!doc.locked_at === args.locked) return ok(current);

    if (
        !args.locked &&
        doc.locked_by !== args.userId &&
        !access.isCreator &&
        !can(access.projectRole, "access.manage")
    )
        return failure("forbidden", DOCUMENT_UNLOCK_FORBIDDEN);

    // `updated_at` stays as it is: locking is not a change to the document,
    // and the file list sorts by it.
    const { data, error } = await db
        .from("documents")
        .update(
            args.locked
                ? { locked_at: new Date().toISOString(), locked_by: args.userId }
                : { locked_at: null, locked_by: null },
        )
        .eq("id", args.documentId)
        .select("id, locked_at, locked_by")
        .maybeSingle();
    if (error) return internalFailure(error);
    if (!data) return failure("not_found", "Document not found");

    let title: string | null = null;
    if (doc.current_version_id) {
        const { data: version } = await db
            .from("document_versions")
            .select("filename")
            .eq("id", doc.current_version_id)
            .maybeSingle();
        title = (version as { filename?: string | null } | null)?.filename ?? null;
    }
    await recordAudit(db, {
        userId: args.userId,
        userEmail: args.userEmail,
        action: args.locked ? "document.locked" : "document.unlocked",
        orgId: doc.org_id ?? null,
        title,
        surface: doc.project_id ? "project" : "assistant",
        projectId: doc.project_id,
        documentId: doc.id,
    });
    const row = data as DocumentLock;
    return ok({
        id: row.id,
        locked_at: row.locked_at ?? null,
        locked_by: row.locked_by ?? null,
    });
}
