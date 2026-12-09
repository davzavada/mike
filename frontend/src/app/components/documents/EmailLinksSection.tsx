"use client";

import { useEffect, useState } from "react";
import { FileTypeIcon } from "@/app/components/shared/FileTypeIcon";
import type { Document } from "@/app/components/shared/types";
import { getEmailLinks, type EmailLinks } from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";
import { LIQUID_GLASS_HOVER_CLASS } from "@/app/components/ui/liquid-surface";

/** An email file (.eml, or Outlook's .msg). */
function isEmailDocumentType(fileType: string | null | undefined) {
    const type = (fileType ?? "").toLowerCase();
    return type === "eml" || type === "msg";
}

/**
 * Whether a document has an email link worth asking the server about: an
 * email stored since its attachments became documents of their own, or a
 * document stored from an email's attachment.
 */
export function hasEmailLinks(doc: Pick<Document, "file_type" | "email_attachments_separate" | "email_parent_document_id">) {
    return (
        !!doc.email_parent_document_id ||
        (isEmailDocumentType(doc.file_type) && doc.email_attachments_separate === true)
    );
}

interface Props {
    doc: Document;
    /** Opens another document in place of this one. */
    onOpenDocument: (documentId: string) => void;
}

/**
 * The email's attachments, each opening as its own document, or for an
 * attachment the email it arrived with. Shown in the document panel's details.
 */
export function EmailLinksSection({ doc, onOpenDocument }: Props) {
    const [attempt, setAttempt] = useState(0);
    // Keyed by the request, so a different document or a retry starts from
    // the placeholder without resetting state inside the effect.
    const requestKey = `${doc.id}:${attempt}`;
    const [result, setResult] = useState<{
        key: string;
        links: EmailLinks | null;
        failed: boolean;
    } | null>(null);
    const current = result?.key === requestKey ? result : null;
    const links = current?.links ?? null;
    const failed = current?.failed ?? false;

    useEffect(() => {
        const controller = new AbortController();
        getEmailLinks(doc.id, controller.signal)
            .then((next) => {
                if (!controller.signal.aborted)
                    setResult({ key: requestKey, links: next, failed: false });
            })
            .catch(() => {
                if (!controller.signal.aborted)
                    setResult({ key: requestKey, links: null, failed: true });
            });
        return () => controller.abort();
    }, [doc.id, requestKey]);

    const isEmail = isEmailDocumentType(doc.file_type);
    const heading = isEmail ? "Attachments" : "Attached to email";

    if (links && !isEmail && !links.parent) return null;
    if (links && isEmail && links.attachments.length === 0) return null;

    const rows = links ? (isEmail ? links.attachments : links.parent ? [links.parent] : []) : [];

    return (
        <section aria-label={heading} className="mt-4 space-y-1.5">
            <h3 className="text-xs font-medium text-gray-900">{heading}</h3>
            {failed ? (
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-gray-500">
                    <span role="alert">Could not load the linked documents.</span>
                    <button
                        type="button"
                        onClick={() => setAttempt((value) => value + 1)}
                        className="font-medium text-gray-700 hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                        Retry
                    </button>
                </p>
            ) : links === null ? (
                <div aria-hidden="true" className="space-y-1">
                    <div className="h-7 animate-pulse rounded-md bg-gray-200" />
                </div>
            ) : (
                <ul className="space-y-0.5">
                    {rows.map((linked) => (
                        <li key={linked.id}>
                            <button
                                type="button"
                                onClick={() => onOpenDocument(linked.id)}
                                title={linked.filename}
                                className={cn(
                                    "flex min-h-7 w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs text-gray-800 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40",
                                    LIQUID_GLASS_HOVER_CLASS,
                                )}
                            >
                                <FileTypeIcon
                                    fileType={linked.file_type}
                                    className="h-3.5 w-3.5 shrink-0"
                                />
                                <span className="min-w-0 flex-1 break-words">
                                    {linked.filename}
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
