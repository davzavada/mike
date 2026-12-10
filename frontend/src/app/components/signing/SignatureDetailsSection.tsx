"use client";

import { useEffect, useState } from "react";
import {
    CircleCheck,
    CircleQuestionMark,
    CircleX,
    type LucideIcon,
} from "lucide-react";
import {
    getDocumentSignatureValidation,
    type DocumentSignatureValidation,
    type SignatureCheckReason,
    type SignatureCheckStatus,
    type SignatureValidation,
    type TimestampValidation,
} from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";

const STATUS_LABELS: Record<
    "signature" | "seal" | "timestamp",
    Record<SignatureCheckStatus, string>
> = {
    signature: {
        valid: "Valid signature",
        invalid: "Invalid signature",
        indeterminate: "Signature could not be verified",
    },
    seal: {
        valid: "Valid seal",
        invalid: "Invalid seal",
        indeterminate: "Seal could not be verified",
    },
    timestamp: {
        valid: "Valid document timestamp",
        invalid: "Invalid document timestamp",
        indeterminate: "Document timestamp could not be verified",
    },
};

const STATUS_LOOK: Record<SignatureCheckStatus, { icon: LucideIcon; tone: string }> = {
    valid: { icon: CircleCheck, tone: "text-green-700" },
    invalid: { icon: CircleX, tone: "text-red-600" },
    indeterminate: { icon: CircleQuestionMark, tone: "text-amber-700" },
};

const LEVEL_LABELS: Record<
    "signature" | "seal",
    Record<NonNullable<SignatureValidation["level"]>, string>
> = {
    signature: {
        qualified: "Qualified electronic signature",
        recognized: "Recognized electronic signature",
        advanced: "Advanced electronic signature",
    },
    seal: {
        qualified: "Qualified electronic seal",
        recognized: "Recognized electronic seal",
        advanced: "Advanced electronic seal",
    },
};

/** Why a signature is not simply valid, as one sentence. */
export function signatureReasonText(
    reason: SignatureCheckReason,
    status: SignatureCheckStatus,
): string {
    switch (reason) {
        case "content_changed":
            return "The document was changed after it was signed.";
        case "signature_invalid":
            return "The signature does not belong to this certificate.";
        case "unreadable":
            return "The signature has a format that cannot be checked here.";
        case "certificate_revoked":
            return status === "invalid"
                ? "The certificate had been revoked before the document was signed."
                : "The certificate has been revoked, and no timestamp proves the signature is older.";
        case "certificate_expired":
            return status === "invalid"
                ? "The certificate had expired before the document was signed."
                : "The certificate has expired, and no timestamp proves the signature is older.";
        case "certificate_not_yet_valid":
            return "The certificate was not yet valid when the document was signed.";
        case "not_trusted":
            return "The issuer of the certificate is not on the EU trusted lists.";
        case "lists_unavailable":
            return "The EU trusted lists could not be loaded. Try again later.";
        case "revocation_unknown":
            return "The issuer did not confirm that the certificate has not been revoked.";
        case "revocation_not_kept":
            return "The certificate has since expired, and its issuer no longer says whether it had been revoked.";
    }
}

/** Why a timestamp is not simply valid, as one sentence. */
export function timestampReasonText(reason: SignatureCheckReason): string {
    switch (reason) {
        case "content_changed":
            return "The timestamp was made for different content.";
        case "signature_invalid":
            return "The timestamp does not belong to its authority's certificate.";
        case "unreadable":
            return "The timestamp has a format that cannot be checked here.";
        case "certificate_revoked":
            return "The timestamp authority's certificate had been revoked.";
        case "certificate_expired":
        case "certificate_not_yet_valid":
            return "The timestamp authority's certificate was not valid at that time.";
        case "not_trusted":
            return "The timestamp authority is not on the EU trusted lists.";
        case "lists_unavailable":
            return "The EU trusted lists could not be loaded. Try again later.";
        case "revocation_unknown":
            return "The issuer did not confirm that the timestamp authority's certificate has not been revoked.";
        case "revocation_not_kept":
            return "The timestamp authority's certificate has since expired, and its issuer no longer says whether it had been revoked.";
    }
}

function timestampSummary(timestamp: TimestampValidation | null): string {
    if (!timestamp) return "No timestamp";
    if (timestamp.status === "invalid") return "Invalid";
    if (timestamp.status === "indeterminate") return "Could not be verified";
    return timestamp.qualified ? "Qualified, valid" : "Valid, not qualified";
}

function formatDateTime(iso: string | null): string | null {
    if (!iso) return null;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}

/**
 * A label with its value, laid out like the panel's document data. A long
 * name wraps instead of being cut: who signed is the point of the row.
 * `note` is a second line in the interface's own words; `detail` is one
 * taken from the certificate, which is never translated.
 */
function Row({
    label,
    value,
    detail,
    note,
    fromCertificate = false,
}: {
    label: string;
    value: string;
    detail?: string | null;
    note?: string | null;
    fromCertificate?: boolean;
}) {
    return (
        <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-2 text-xs">
            <span className="text-gray-600">{label}</span>
            <span className="min-w-0 break-words text-gray-800">
                <span
                    className="block"
                    {...(fromCertificate ? { "data-no-translate": true } : {})}
                >
                    {value}
                </span>
                {detail && detail !== value && (
                    <span className="block text-gray-500" data-no-translate>
                        {detail}
                    </span>
                )}
                {note && <span className="block text-gray-500">{note}</span>}
            </span>
        </div>
    );
}

function StatusLine({
    status,
    label,
}: {
    status: SignatureCheckStatus;
    label: string;
}) {
    const { icon: Icon, tone } = STATUS_LOOK[status];
    return (
        <div className={cn("flex items-start gap-1.5 text-xs font-medium", tone)}>
            <Icon aria-hidden="true" className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{label}</span>
        </div>
    );
}

function Reasons({
    status,
    sentences,
}: {
    status: SignatureCheckStatus;
    sentences: string[];
}) {
    if (sentences.length === 0) return null;
    return (
        <ul
            className={cn(
                "space-y-1 text-xs",
                status === "invalid" ? "text-red-600" : "text-amber-800",
            )}
        >
            {sentences.map((sentence) => (
                <li key={sentence}>{sentence}</li>
            ))}
        </ul>
    );
}

function SignatureEntry({ signature }: { signature: SignatureValidation }) {
    const timestamp = signature.timestamp;
    if (signature.kind === "timestamp") {
        return (
            <li className="space-y-1.5">
                <StatusLine
                    status={signature.status}
                    label={STATUS_LABELS.timestamp[signature.status]}
                />
                <Row label="Time" value={formatDateTime(signature.signed_at) ?? "—"} />
                <Row
                    label="Type"
                    value={
                        timestamp?.qualified
                            ? "Qualified timestamp"
                            : signature.status === "valid"
                              ? "Timestamp, not qualified"
                              : "Not determined"
                    }
                />
                <Row
                    label="Issued by"
                    value={timestamp?.authority_name ?? "—"}
                    detail={timestamp?.authority_organization}
                    fromCertificate
                />
                <Reasons
                    status={signature.status}
                    sentences={signature.reasons.map(timestampReasonText)}
                />
            </li>
        );
    }

    const kind = signature.seal ? "seal" : "signature";
    const signedAt = formatDateTime(signature.signed_at);
    // What is wrong with the timestamp is said once, also when the same
    // cause (the lists being out of reach) already explains the signature.
    const timestampSentences = (timestamp?.reasons ?? [])
        .filter(
            (reason) =>
                !(
                    reason === "lists_unavailable" &&
                    signature.reasons.includes(reason)
                ),
        )
        .map(timestampReasonText);
    return (
        <li className="space-y-1.5">
            <StatusLine
                status={signature.status}
                label={STATUS_LABELS[kind][signature.status]}
            />
            <Row
                label="Signed by"
                value={signature.signer_name ?? "—"}
                detail={signature.signer_organization}
                fromCertificate
            />
            <Row
                label="Signed"
                value={signedAt ?? "—"}
                note={
                    !signedAt
                        ? null
                        : signature.time_source === "timestamp"
                          ? "Time confirmed by the timestamp"
                          : "Time stated by the signer"
                }
            />
            <Row
                label="Type"
                value={
                    signature.level
                        ? LEVEL_LABELS[kind][signature.level]
                        : "Not determined"
                }
            />
            <Row
                label="Issued by"
                value={signature.issuer_name ?? "—"}
                detail={signature.issuer_organization}
                fromCertificate
            />
            <Row
                label="Timestamp"
                value={timestampSummary(timestamp)}
                note={timestamp ? formatDateTime(timestamp.time) : null}
            />
            {timestamp && (
                <Row
                    label="Timestamp issued by"
                    value={timestamp.authority_name ?? "—"}
                    detail={timestamp.authority_organization}
                    fromCertificate
                />
            )}
            <Reasons
                status={signature.status}
                sentences={signature.reasons.map((reason) =>
                    signatureReasonText(reason, signature.status),
                )}
            />
            {timestamp && (
                <Reasons status={timestamp.status} sentences={timestampSentences} />
            )}
        </li>
    );
}

const HEADING_CLASS = "mb-3 mt-4 shrink-0 text-xs font-medium text-gray-900";

function Skeleton() {
    return (
        <div
            role="status"
            aria-label="Checking signatures"
            className="shrink-0 animate-pulse space-y-2 py-2 motion-reduce:animate-none"
        >
            <div className="h-3.5 w-2/5 rounded-full bg-gray-200" />
            {["w-3/5", "w-2/5", "w-4/5", "w-3/5", "w-1/2"].map((width, index) => (
                <div
                    key={index}
                    className="grid grid-cols-[112px_minmax(0,1fr)] gap-2"
                >
                    <div className="h-3 w-16 rounded-full bg-gray-200" />
                    <div className={cn("h-3 rounded-full bg-gray-200", width)} />
                </div>
            ))}
        </div>
    );
}

type Loaded =
    | { key: string; attempt: number; data: DocumentSignatureValidation }
    | { key: string; attempt: number; data: null };

/**
 * "Signature Data" in the document details: for each signature and document
 * timestamp the file carries, whether it holds, who made it, of what kind it
 * is and who issued the certificate. Renders nothing for a file nobody
 * signed.
 *
 * `expectSignatures` says the file is known to carry some, so the section
 * holds its place while the check runs; without it the section appears only
 * once signatures are found.
 */
export function SignatureDetailsSection({
    documentId,
    versionId,
    expectSignatures = false,
}: {
    documentId: string;
    versionId: string | null;
    expectSignatures?: boolean;
}) {
    const key = `${documentId}:${versionId ?? ""}`;
    const [attempt, setAttempt] = useState(0);
    const [loaded, setLoaded] = useState<Loaded | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        getDocumentSignatureValidation(documentId, versionId, controller.signal)
            .then((data) => {
                if (!controller.signal.aborted) setLoaded({ key, attempt, data });
            })
            .catch(() => {
                // Shown in the section itself: a failed check is not worth a
                // popup over the document the person came to read.
                if (!controller.signal.aborted)
                    setLoaded({ key, attempt, data: null });
            });
        return () => controller.abort();
    }, [documentId, versionId, key, attempt]);

    const current =
        loaded && loaded.key === key && loaded.attempt === attempt ? loaded : null;

    if (!current) {
        if (!expectSignatures) return null;
        return (
            <>
                <div className={HEADING_CLASS}>Signature Data</div>
                <Skeleton />
            </>
        );
    }
    if (!current.data) {
        if (!expectSignatures) return null;
        return (
            <>
                <div className={HEADING_CLASS}>Signature Data</div>
                <div className="shrink-0 space-y-1.5 py-2 text-xs text-gray-600">
                    <p>The signatures could not be checked.</p>
                    <button
                        type="button"
                        onClick={() => setAttempt((value) => value + 1)}
                        className="rounded-sm font-medium text-gray-900 underline underline-offset-2 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                    >
                        Try again
                    </button>
                </div>
            </>
        );
    }
    if (current.data.signatures.length === 0) return null;

    return (
        <>
            <div className={HEADING_CLASS}>Signature Data</div>
            {/* Takes the room it needs and scrolls when the column runs
                out, so the versions below keep theirs. */}
            <div className="min-h-24 shrink overflow-y-auto py-2">
                <ul className="space-y-4">
                    {current.data.signatures.map((signature, index) => (
                        <SignatureEntry
                            key={`${signature.field_name ?? ""}:${index}`}
                            signature={signature}
                        />
                    ))}
                </ul>
                {current.data.modified_after_signing && (
                    <p className="mt-3 text-xs text-amber-800">
                        Content was added to the file after the last signature.
                    </p>
                )}
                <p className="mt-3 text-xs text-gray-500">
                    Checked against the EU trusted lists.
                </p>
            </div>
        </>
    );
}
