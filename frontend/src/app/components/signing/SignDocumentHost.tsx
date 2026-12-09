"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { SignedDocumentResult } from "@/app/lib/mikeApi";

// Signing is reached from several places (the files table, a document's
// panel, the viewer's header). They ask for the dialog here instead of each
// keeping one, the way a toast is asked for: the dialog is mounted once, in
// the app's providers, and its code is loaded when it is first opened.

export type SignDocumentRequest = {
    documentId: string;
    filename: string;
    /** Called once the signed or timestamped file is stored. */
    onSigned?: (result: SignedDocumentResult) => void;
};

/** Which documents the server can sign: a PDF, or a Word file as its PDF. */
export function canSignFileType(fileType: string | null | undefined): boolean {
    return fileType === "pdf" || fileType === "docx" || fileType === "doc";
}

let present: ((request: SignDocumentRequest) => void) | null = null;

/** Opens the Sign dialog for a document. */
export function openSignDocument(request: SignDocumentRequest): void {
    present?.(request);
}

const SignDocumentModal = dynamic(
    () => import("./SignDocumentModal").then((module) => module.SignDocumentModal),
    { ssr: false },
);

export function SignDocumentHost() {
    const [request, setRequest] = useState<SignDocumentRequest | null>(null);

    useEffect(() => {
        present = setRequest;
        return () => {
            present = null;
        };
    }, []);

    if (!request) return null;
    return (
        <SignDocumentModal
            key={request.documentId}
            documentId={request.documentId}
            filename={request.filename}
            onClose={() => setRequest(null)}
            onSigned={request.onSigned}
        />
    );
}
