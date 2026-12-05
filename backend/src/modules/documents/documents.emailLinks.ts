// The link between an uploaded email and the attachments stored as documents
// of their own (documents.email_parent_document_id). Each side is listed only
// when the caller may open it: an attachment can since have moved to a
// project the caller is not in, and an email can have gone.

import type { EmailLinkedDocument, EmailLinks } from "@mike/contracts";
import { attachActiveVersionPaths } from "../../lib/documentVersions";
import { ensureDocumentAccess } from "./documents.access";
import type { Db } from "./documents.shared";

export type { EmailLinkedDocument, EmailLinks };

/** At most this many attachments are stored per email (lib/emailFile.ts). */
const MAX_LINKED_ATTACHMENTS = 50;

type LinkRow = {
    id: string;
    status: string;
    created_at: string;
    current_version_id: string | null;
    filename?: string | null;
    file_type?: string | null;
};

async function describe(db: Db, rows: LinkRow[]): Promise<EmailLinkedDocument[]> {
    await attachActiveVersionPaths(db, rows);
    return rows.map((row) => ({
        id: row.id,
        filename: row.filename?.trim() || "Untitled document",
        file_type: row.file_type ?? null,
        status: row.status,
    }));
}

export async function getEmailLinks(
    documentId: string,
    userId: string,
    userEmail: string | undefined,
    db: Db,
): Promise<
    | { ok: true; links: EmailLinks }
    | { ok: false; kind: "not_found" | "forbidden" }
    | { ok: false; kind: "error"; error: unknown }
> {
    const access = await ensureDocumentAccess(documentId, userId, userEmail, db, {
        select: "id, user_id, project_id, org_id, workflow_id, archived_at, email_parent_document_id",
    });
    if (!access.ok) return access;
    const parentId =
        (access.doc as { email_parent_document_id?: string | null })
            .email_parent_document_id ?? null;

    const { data: children, error } = await db
        .from("documents")
        .select("id, status, created_at, current_version_id")
        .eq("email_parent_document_id", documentId)
        .is("archived_at", null)
        .order("created_at", { ascending: true })
        .limit(MAX_LINKED_ATTACHMENTS);
    if (error) return { ok: false, kind: "error", error };

    const visibleChildren: LinkRow[] = [];
    for (const child of (children ?? []) as LinkRow[]) {
        const childAccess = await ensureDocumentAccess(child.id, userId, userEmail, db);
        if (childAccess.ok) visibleChildren.push(child);
        else if (childAccess.kind === "error")
            return { ok: false, kind: "error", error: childAccess.error };
    }

    let parent: EmailLinkedDocument | null = null;
    if (parentId) {
        const parentAccess = await ensureDocumentAccess(parentId, userId, userEmail, db, {
            select: "id, user_id, project_id, org_id, workflow_id, archived_at, status, created_at, current_version_id",
        });
        if (parentAccess.ok) {
            [parent] = await describe(db, [parentAccess.doc as unknown as LinkRow]);
        } else if (parentAccess.kind === "error") {
            return { ok: false, kind: "error", error: parentAccess.error };
        }
    }

    return {
        ok: true,
        links: { parent, attachments: await describe(db, visibleChildren) },
    };
}
