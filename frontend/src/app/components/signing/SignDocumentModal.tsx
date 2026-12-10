"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
    InputUI,
    PillButtonUI,
    ToggleSwitchUI,
    authInputUIClassName,
} from "@mike/ui";
import { Modal } from "@/app/components/modals/Modal";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import {
    certificateIsExpired,
    formatCertificateDate,
} from "@/app/components/settings/SigningCertificatesSection";
import { Disclosure } from "@/app/components/ui/disclosure";
import { FieldLabel } from "@/app/components/ui/form-field";
import { showToast } from "@/app/components/ui/toast";
import { useMfaRetry } from "@/app/hooks/useMfaRetry";
import {
    getDocumentPdfForSigning,
    getDocumentSigningState,
    getSigningSettings,
    signDocument,
    signUnsavedPdf,
    timestampDocument,
    timestampUnsavedPdf,
    type DocumentSignature,
    type DocumentSigningState,
    type SignaturePlacement,
    type SignedDocumentResult,
    type SigningOutput,
    type SigningSettings,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { loadPdf, readFileAsBase64, type LoadedPdf } from "./pdfPages";
import {
    DEFAULT_PAGE_SIZE,
    SignaturePlacementEditor,
    cornerPlacement,
} from "./SignaturePlacementEditor";

// The dialog's height, and what is left of it for the page once the header,
// the toggle, the page controls, the hint and the footer have their room.
const MODAL_HEIGHT_CLASS = "h-[min(900px,calc(100dvh-2rem))]";
const PAGE_MAX_HEIGHT = "(min(900px, 100dvh - 2rem) - 16rem)";

const BODY_LAYOUT_CLASS =
    "min-h-0 flex-1 overflow-y-auto lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[minmax(0,1fr)] lg:gap-6 lg:overflow-visible";

/**
 * Stands where the page will be while it loads: the same shape and the same
 * limit on its height, so nothing moves when the page arrives.
 */
function PagePlaceholder({ label }: { label?: string }) {
    return (
        <div
            role={label ? "status" : undefined}
            aria-label={label}
            className="mx-auto w-full animate-pulse rounded-lg bg-app-surface"
            style={{
                aspectRatio: `${DEFAULT_PAGE_SIZE.width} / ${DEFAULT_PAGE_SIZE.height}`,
                maxWidth: `calc(${PAGE_MAX_HEIGHT} * ${(DEFAULT_PAGE_SIZE.width / DEFAULT_PAGE_SIZE.height).toFixed(4)})`,
            }}
        />
    );
}

const OUTPUT_OPTIONS: { value: SigningOutput; label: string }[] = [
    { value: "version", label: "New version" },
    { value: "copy", label: "Separate copy" },
];

function formatSignatureTime(value: string): string {
    return new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
    });
}

/** One line for a signature or timestamp the document already carries. */
export function describeSignature(signature: DocumentSignature): string {
    if (signature.kind === "timestamp") {
        return signature.timestamped_at
            ? `Document timestamp of ${formatSignatureTime(signature.timestamped_at)}`
            : "Document timestamp";
    }
    const name = signature.signer_name ?? "Unknown signer";
    if (signature.timestamped_at)
        return `Signed by ${name}, with a timestamp of ${formatSignatureTime(signature.timestamped_at)}`;
    if (signature.signed_at)
        return `Signed by ${name} on ${formatSignatureTime(signature.signed_at)}`;
    return `Signed by ${name}`;
}

type Loaded = {
    settings: SigningSettings;
    state: DocumentSigningState;
};

/** A PDF from this computer has nowhere to be stored and nothing known on it. */
const UNSAVED_FILE_STATE: DocumentSigningState = {
    is_pdf: true,
    can_add_version: false,
    can_save_copy: false,
    signatures: [],
};

/** A PDF signed or timestamped without being stored, handed to the caller. */
export type SignedFile = {
    blob: Blob;
    kind: "sign" | "timestamp";
    /** The language of the person's signature, for naming the file. */
    language: "cs" | "en";
};

type SignDocumentModalProps = {
    filename: string;
    onClose: () => void;
} & (
    | {
          documentId: string;
          file?: undefined;
          /** Called once the signed or timestamped file is stored. */
          onSigned?: (result: SignedDocumentResult) => void;
      }
    | {
          /**
           * A PDF from this computer. It is signed and handed back through
           * `onSignedFile`; nothing is stored.
           */
          file: File;
          documentId?: undefined;
          onSignedFile: (result: SignedFile) => void;
      }
);

/**
 * Signs a document with one of the person's certificates, or adds a document
 * timestamp to it. A PDF gets the signed file as its next version or as a
 * copy beside it; a Word document is signed as its PDF and saved as a copy.
 * A file from the person's computer is signed and handed back instead.
 */
export function SignDocumentModal(props: SignDocumentModalProps) {
    const { documentId, file, filename, onClose } = props;
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [pdf, setPdf] = useState<LoadedPdf | null>(null);
    const [pdfFailed, setPdfFailed] = useState(false);

    const [certificateId, setCertificateId] = useState("");
    const [password, setPassword] = useState("");
    const [withTimestamp, setWithTimestamp] = useState(false);
    const [visible, setVisible] = useState(true);
    const [placement, setPlacement] = useState<SignaturePlacement | null>(null);
    const [reason, setReason] = useState("");
    const [location, setLocation] = useState("");
    const [output, setOutput] = useState<SigningOutput>("version");
    const [busy, setBusy] = useState<"sign" | "timestamp" | null>(null);
    const [error, setError] = useState<string | null>(null);
    const mfa = useMfaRetry();

    useEffect(() => {
        const controller = new AbortController();
        Promise.all([
            getSigningSettings(controller.signal),
            documentId
                ? getDocumentSigningState(documentId, controller.signal)
                : UNSAVED_FILE_STATE,
        ])
            .then(([settings, state]) => {
                if (controller.signal.aborted) return;
                setLoaded({ settings, state });
                const usable =
                    settings.certificates.find((item) => !certificateIsExpired(item)) ??
                    settings.certificates[0];
                setCertificateId(usable?.id ?? "");
                // The person's usual reason and place, for the lines their
                // signature shows; either can still be changed here.
                const { style } = settings;
                if (style.show_reason) setReason(style.default_reason ?? "");
                if (style.show_location) setLocation(style.default_location ?? "");
                // There is always an authority: the person's own or the default.
                setWithTimestamp(true);
                setOutput(state.can_add_version ? "version" : "copy");
            })
            .catch((cause) => {
                if (controller.signal.aborted) return;
                setLoadError(
                    userFacingApiError(cause, "This document could not be prepared for signing. Try again."),
                );
            });
        return () => controller.abort();
    }, [documentId, file]);

    // The pages are only needed for placing a visible signature, and only
    // once there is something to sign with.
    const canPlace = Boolean(loaded && loaded.settings.certificates.length > 0);
    useEffect(() => {
        if (!canPlace) return;
        let cancelled = false;
        let opened: LoadedPdf | null = null;
        (documentId
            ? getDocumentPdfForSigning(documentId)
            : (file as File).arrayBuffer()
        )
            .then((bytes) => loadPdf(bytes))
            .then((document) => {
                if (cancelled) return document.destroy();
                opened = document;
                setPdf(document);
                // A signature usually closes a document: last page, bottom right.
                setPlacement({
                    page: document.pageCount,
                    ...cornerPlacement("bottom-right", DEFAULT_PAGE_SIZE),
                });
            })
            .catch(() => {
                if (!cancelled) setPdfFailed(true);
            });
        return () => {
            cancelled = true;
            opened?.destroy();
        };
    }, [canPlace, documentId, file]);

    const certificates = loaded?.settings.certificates ?? [];
    const certificate = certificates.find((item) => item.id === certificateId) ?? null;
    const expired = certificate ? certificateIsExpired(certificate) : false;
    const state = loaded?.state ?? null;
    const canStore = Boolean(
        state && (file || state.can_add_version || state.can_save_copy),
    );
    const needsPassword = Boolean(certificate && !certificate.password_stored);
    const waitingForPages = visible && !pdf && !pdfFailed;
    const canSign =
        Boolean(certificate) &&
        !expired &&
        canStore &&
        !busy &&
        (!needsPassword || password.length > 0) &&
        !waitingForPages;

    function finish(result: SignedDocumentResult, kind: "sign" | "timestamp") {
        showToast({
            tone: "success",
            message:
                result.output === "copy"
                    ? kind === "sign"
                        ? "The signed copy was saved next to the document."
                        : "The timestamped copy was saved next to the document."
                    : kind === "sign"
                      ? "The document was signed."
                      : "The timestamp was added to the document.",
        });
        if (props.documentId) props.onSigned?.(result);
        onClose();
    }

    /** The signed file goes back to the caller, which hands it to the person. */
    function finishFile(blob: Blob, kind: "sign" | "timestamp") {
        if (!props.file) return;
        props.onSignedFile({
            blob,
            kind,
            language: loaded?.settings.style.language ?? "en",
        });
        onClose();
    }

    async function sign() {
        if (!certificate || busy) return;
        setBusy("sign");
        setError(null);
        try {
            const options = {
                certificateId: certificate.id,
                password: needsPassword ? password : null,
                timestamp: withTimestamp,
                placement: visible && !pdfFailed ? placement : null,
                reason,
                location,
                timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            };
            if (documentId) {
                finish(await signDocument(documentId, { ...options, output }), "sign");
            } else {
                finishFile(
                    await signUnsavedPdf({
                        ...options,
                        fileBase64: await readFileAsBase64(file as File),
                    }),
                    "sign",
                );
            }
        } catch (cause) {
            if (!mfa.intercept(cause, () => void sign()))
                setError(userFacingApiError(cause, "The document could not be signed. Try again."));
        } finally {
            setBusy(null);
        }
    }

    async function timestampOnly() {
        if (busy) return;
        setBusy("timestamp");
        setError(null);
        try {
            if (documentId) {
                finish(await timestampDocument(documentId, output), "timestamp");
            } else {
                finishFile(
                    await timestampUnsavedPdf(await readFileAsBase64(file as File)),
                    "timestamp",
                );
            }
        } catch (cause) {
            if (!mfa.intercept(cause, () => void timestampOnly()))
                setError(userFacingApiError(cause, "The timestamp could not be added. Try again."));
        } finally {
            setBusy(null);
        }
    }

    const ready = loaded !== null && certificates.length > 0;

    return (
        <>
            <Modal
                open
                onClose={onClose}
                breadcrumbs={[filename, "Sign"]}
                size="xl"
                className={MODAL_HEIGHT_CLASS}
                cancelAction={{ label: "Cancel", onClick: onClose, disabled: busy !== null }}
                primaryAction={
                    ready
                        ? {
                              label: busy === "sign" ? "Signing..." : "Sign",
                              onClick: () => void sign(),
                              disabled: !canSign,
                          }
                        : undefined
                }
            >
                {loadError ? (
                    <p role="alert" className="pb-5 text-sm text-red-600">
                        {loadError}
                    </p>
                ) : !loaded || !state ? (
                    <div
                        role="status"
                        aria-label="Preparing the document"
                        className={BODY_LAYOUT_CLASS}
                    >
                        <div className="space-y-3 pb-5 lg:px-1">
                            <div className="h-5 w-40 animate-pulse rounded-md bg-app-surface" />
                            <div className="mx-auto h-7 w-36 animate-pulse rounded-md bg-app-surface" />
                            <PagePlaceholder />
                        </div>
                        <div className="space-y-3 pb-5 lg:px-1">
                            <div className="h-5 w-24 animate-pulse rounded-md bg-app-surface" />
                            <div className="h-10 animate-pulse rounded-xl bg-app-surface" />
                            <div className="h-5 w-48 animate-pulse rounded-md bg-app-surface" />
                            <div className="h-10 animate-pulse rounded-xl bg-app-surface" />
                        </div>
                    </div>
                ) : certificates.length === 0 ? (
                    <div className="space-y-3 pb-5">
                        <p className="text-sm text-gray-700">
                            You have no signing certificate yet.
                        </p>
                        <p className="text-sm text-gray-500">
                            Upload your certificate (a .p12 or .pfx file) in Settings, then come back to sign this document.
                        </p>
                        <Link
                            href="/settings/signing"
                            className="inline-block text-sm font-medium text-blue-600 underline underline-offset-2"
                        >
                            Open signing settings
                        </Link>
                    </div>
                ) : (
                    <div data-modal-scroll="vertical" className={BODY_LAYOUT_CLASS}>
                        <div className="space-y-3 pb-5 lg:min-h-0 lg:overflow-y-auto lg:px-1">
                            <div className="flex items-center justify-between gap-3">
                                <p className="text-sm font-medium text-gray-700">
                                    Visible signature
                                </p>
                                <ToggleSwitchUI
                                    checked={visible}
                                    disabled={busy !== null}
                                    aria-label="Visible signature"
                                    onCheckedChange={setVisible}
                                />
                            </div>
                            {!visible ? (
                                <p className="text-sm text-gray-500">
                                    Nothing is drawn on the page. The document is signed just the same.
                                </p>
                            ) : pdfFailed ? (
                                <p role="alert" className="text-sm text-red-600">
                                    The pages could not be shown, so the signature will not be drawn. The document can still be signed.
                                </p>
                            ) : pdf && placement ? (
                                <SignaturePlacementEditor
                                    pdf={pdf}
                                    placement={placement}
                                    onChange={setPlacement}
                                    disabled={busy !== null}
                                    maxPageHeight={PAGE_MAX_HEIGHT}
                                />
                            ) : (
                                <>
                                    <div className="mx-auto h-7 w-36 animate-pulse rounded-md bg-app-surface" />
                                    <PagePlaceholder label="Loading the pages" />
                                </>
                            )}
                        </div>
                        <div className="space-y-5 pb-5 lg:min-h-0 lg:overflow-y-auto lg:px-1">
                        {state.signatures.length > 0 ? (
                            <div className="space-y-1">
                                <p className="text-sm font-medium text-gray-700">
                                    Already on this document
                                </p>
                                <ul className="space-y-1">
                                    {state.signatures.map((signature) => (
                                        <li
                                            key={signature.field_name}
                                            className="break-words text-sm text-gray-500"
                                        >
                                            {describeSignature(signature)}
                                        </li>
                                    ))}
                                </ul>
                                <p className="text-sm text-gray-500">
                                    Your signature is added after them and leaves them valid.
                                </p>
                            </div>
                        ) : null}

                        {!state.is_pdf ? (
                            <p className="text-sm text-gray-500">
                                This is not a PDF, so it is signed as a PDF and the signed PDF is saved next to it.
                            </p>
                        ) : null}
                        {!canStore ? (
                            <p role="alert" className="text-sm text-red-600">
                                You can only view this document, so a signed file cannot be saved here.
                            </p>
                        ) : null}

                        <div>
                            <FieldLabel htmlFor="sign-certificate">Certificate</FieldLabel>
                            <ModalSelect
                                id="sign-certificate"
                                aria-label="Certificate"
                                value={certificateId}
                                onChange={setCertificateId}
                                disabled={busy !== null || certificates.length < 2}
                                wrapLabels
                                options={certificates.map((item) => ({
                                    value: item.id,
                                    label: item.label,
                                }))}
                            />
                            {certificate ? (
                                <p
                                    className={`mt-2 text-sm ${expired ? "text-red-600" : "text-gray-500"}`}
                                    role={expired ? "alert" : undefined}
                                >
                                    {expired
                                        ? `This certificate expired on ${formatCertificateDate(certificate.not_after)} and can no longer sign.`
                                        : certificate.qualified
                                          ? `Qualified certificate, valid until ${formatCertificateDate(certificate.not_after)}`
                                          : `Valid until ${formatCertificateDate(certificate.not_after)}`}
                                </p>
                            ) : null}
                        </div>

                        {needsPassword ? (
                            <div>
                                <FieldLabel htmlFor="sign-password">
                                    Certificate password
                                </FieldLabel>
                                <InputUI
                                    id="sign-password"
                                    type="password"
                                    autoComplete="off"
                                    value={password}
                                    disabled={busy !== null}
                                    onChange={(event) => setPassword(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" && canSign) void sign();
                                    }}
                                    className={`w-full ${authInputUIClassName}`}
                                />
                            </div>
                        ) : null}

                        <Disclosure label="Advanced" contentClassName="space-y-5">
                            <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 space-y-1">
                                    <p className="text-sm font-medium text-gray-700">
                                        Add a timestamp
                                    </p>
                                    <p className="text-sm text-gray-500">
                                        Proves when you signed and keeps the signature verifiable after the certificate expires.
                                    </p>
                                </div>
                                <ToggleSwitchUI
                                    checked={withTimestamp}
                                    disabled={busy !== null}
                                    aria-label="Add a timestamp"
                                    onCheckedChange={setWithTimestamp}
                                />
                            </div>

                            {state.can_add_version && state.can_save_copy ? (
                                <div>
                                    <FieldLabel as="p">Save the signed document as</FieldLabel>
                                    <ModalSegmentedToggle
                                        value={output}
                                        onChange={setOutput}
                                        options={OUTPUT_OPTIONS}
                                        disabled={busy !== null}
                                        className="w-full"
                                    />
                                    <p className="mt-2 text-sm text-gray-500">
                                        {output === "version"
                                            ? "The signed PDF becomes the document's newest version. Earlier versions stay in its history."
                                            : "The document stays as it is, and the signed PDF is saved next to it."}
                                    </p>
                                </div>
                            ) : null}

                            <div className="grid gap-4 sm:grid-cols-2">
                                <div className="min-w-0">
                                    <FieldLabel htmlFor="sign-reason">
                                        Reason (optional)
                                    </FieldLabel>
                                    <InputUI
                                        id="sign-reason"
                                        type="text"
                                        maxLength={200}
                                        value={reason}
                                        disabled={busy !== null}
                                        onChange={(event) => setReason(event.target.value)}
                                        className={`w-full ${authInputUIClassName}`}
                                    />
                                </div>
                                <div className="min-w-0">
                                    <FieldLabel htmlFor="sign-location">
                                        Place (optional)
                                    </FieldLabel>
                                    <InputUI
                                        id="sign-location"
                                        type="text"
                                        maxLength={200}
                                        value={location}
                                        disabled={busy !== null}
                                        onChange={(event) => setLocation(event.target.value)}
                                        className={`w-full ${authInputUIClassName}`}
                                    />
                                </div>
                            </div>
                            {canStore ? (
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0 space-y-1">
                                        <p className="text-sm font-medium text-gray-700">
                                            Timestamp without a signature
                                        </p>
                                        <p className="text-sm text-gray-500">
                                            {file
                                                ? "Adds a document timestamp and downloads the file, with no signature of yours."
                                                : "Adds a document timestamp and saves the file, with no signature of yours."}
                                        </p>
                                    </div>
                                    <PillButtonUI
                                        tone="white"
                                        size="sm"
                                        className="shrink-0"
                                        disabled={busy !== null}
                                        loading={busy === "timestamp"}
                                        onClick={() => void timestampOnly()}
                                    >
                                        Timestamp only
                                    </PillButtonUI>
                                </div>
                            ) : null}
                        </Disclosure>

                        {error ? (
                            <p role="alert" className="text-sm text-red-600">
                                {error}
                            </p>
                        ) : null}
                    </div>
                    </div>
                )}
            </Modal>
            {mfa.popup}
        </>
    );
}
