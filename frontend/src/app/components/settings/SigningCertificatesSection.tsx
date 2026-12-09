"use client";

import { useRef, useState } from "react";
import {
    GlassCardUI,
    InputUI,
    PillButtonUI,
    ToggleSwitchUI,
    authInputUIClassName,
} from "@mike/ui";
import { Modal } from "@/app/components/modals/Modal";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";
import { readFileAsBase64 } from "@/app/components/signing/pdfPages";
import { FieldLabel } from "@/app/components/ui/form-field";
import { useMfaRetry } from "@/app/hooks/useMfaRetry";
import {
    addSigningCertificate,
    deleteSigningCertificate,
    updateSigningCertificate,
    type SigningCertificate,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { SettingsHeading } from "./SettingsHeading";
import { SettingsRow } from "./SettingsRow";
import { SettingsDescription, SettingsLabel } from "./SettingsText";

/** Mirrors MAX_PKCS12_BYTES in the backend signing module. */
const MAX_CERTIFICATE_BYTES = 100 * 1024;

export function formatCertificateDate(value: string): string {
    return new Date(value).toLocaleDateString(undefined, {
        day: "numeric",
        month: "numeric",
        year: "numeric",
    });
}

export function certificateIsExpired(certificate: SigningCertificate): boolean {
    return new Date(certificate.not_after).getTime() < Date.now();
}

/**
 * The person's signing certificates: PKCS#12 files (.p12, .pfx) with the
 * private key, stored encrypted on the server. The password is stored only
 * when asked for; otherwise each signature asks for it.
 */
export function SigningCertificatesSection({
    certificates,
    onChange,
}: {
    certificates: SigningCertificate[];
    onChange: (certificates: SigningCertificate[]) => void;
}) {
    const [adding, setAdding] = useState(false);
    const [passwordFor, setPasswordFor] = useState<SigningCertificate | null>(null);
    const [removing, setRemoving] = useState<SigningCertificate | null>(null);
    const [removeBusy, setRemoveBusy] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const mfa = useMfaRetry();

    const replace = (next: SigningCertificate) =>
        onChange(
            certificates.some((item) => item.id === next.id)
                ? certificates.map((item) => (item.id === next.id ? next : item))
                : [...certificates, next],
        );

    async function forgetPassword(certificate: SigningCertificate) {
        setBusyId(certificate.id);
        setError(null);
        try {
            replace(await updateSigningCertificate(certificate.id, { password: null }));
        } catch (cause) {
            if (!mfa.intercept(cause, () => void forgetPassword(certificate)))
                setError(userFacingApiError(cause, "The password could not be removed. Try again."));
        } finally {
            setBusyId(null);
        }
    }

    async function remove(certificate: SigningCertificate) {
        setRemoveBusy(true);
        setError(null);
        try {
            await deleteSigningCertificate(certificate.id);
            onChange(certificates.filter((item) => item.id !== certificate.id));
            setRemoving(null);
        } catch (cause) {
            setRemoving(null);
            if (!mfa.intercept(cause, () => void remove(certificate)))
                setError(userFacingApiError(cause, "The certificate could not be removed. Try again."));
        } finally {
            setRemoveBusy(false);
        }
    }

    return (
        <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <SettingsHeading id="certificates">Certificates</SettingsHeading>
                <PillButtonUI tone="blue" size="sm" onClick={() => setAdding(true)}>
                    Add certificate
                </PillButtonUI>
            </div>
            <SettingsDescription>
                Upload your certificate together with its private key, as a .p12 or .pfx file. It is stored encrypted and used only when you sign a document.
            </SettingsDescription>
            {error ? (
                <p role="alert" className="text-sm text-red-600">
                    {error}
                </p>
            ) : null}
            <GlassCardUI>
                {certificates.length === 0 ? (
                    <SettingsRow>
                        <SettingsDescription>
                            No certificate yet. Add one to start signing documents.
                        </SettingsDescription>
                    </SettingsRow>
                ) : (
                    certificates.map((certificate) => {
                        const expired = certificateIsExpired(certificate);
                        const busy = busyId === certificate.id;
                        return (
                            <SettingsRow key={certificate.id}>
                                <div className="min-w-0 space-y-1">
                                    <SettingsLabel>{certificate.label}</SettingsLabel>
                                    {certificate.subject_name !== certificate.label ? (
                                        <p className="break-words text-sm text-gray-500">
                                            {certificate.subject_name}
                                        </p>
                                    ) : null}
                                    {certificate.subject_organization ? (
                                        <p className="break-words text-sm text-gray-500">
                                            {certificate.subject_organization}
                                        </p>
                                    ) : null}
                                    <p className="break-words text-sm text-gray-500">
                                        {`Issued by ${certificate.issuer_name}`}
                                    </p>
                                    <p className={expired ? "text-sm text-red-600" : "text-sm text-gray-500"}>
                                        {expired
                                            ? `Expired on ${formatCertificateDate(certificate.not_after)}`
                                            : `Valid until ${formatCertificateDate(certificate.not_after)}`}
                                    </p>
                                    <SettingsDescription>
                                        {certificate.qualified
                                            ? "Qualified certificate"
                                            : "Not a qualified certificate"}
                                    </SettingsDescription>
                                    <SettingsDescription>
                                        {!certificate.has_password
                                            ? "This certificate has no password."
                                            : certificate.password_stored
                                              ? "The password is saved, so signing does not ask for it."
                                              : "Signing asks for the password every time."}
                                    </SettingsDescription>
                                </div>
                                <div className="flex shrink-0 flex-wrap items-center gap-2">
                                    {!certificate.has_password ? null : certificate.password_stored ? (
                                        <PillButtonUI
                                            tone="white"
                                            size="sm"
                                            disabled={busy}
                                            aria-label={`Forget the password of ${certificate.label}`}
                                            onClick={() => void forgetPassword(certificate)}
                                        >
                                            Forget password
                                        </PillButtonUI>
                                    ) : (
                                        <PillButtonUI
                                            tone="white"
                                            size="sm"
                                            disabled={busy}
                                            aria-label={`Save the password of ${certificate.label}`}
                                            onClick={() => setPasswordFor(certificate)}
                                        >
                                            Save password
                                        </PillButtonUI>
                                    )}
                                    <PillButtonUI
                                        tone="white"
                                        size="sm"
                                        disabled={busy}
                                        aria-label={`Remove ${certificate.label}`}
                                        onClick={() => setRemoving(certificate)}
                                    >
                                        Remove
                                    </PillButtonUI>
                                </div>
                            </SettingsRow>
                        );
                    })
                )}
            </GlassCardUI>
            <SettingsDescription>
                A certificate kept in a file makes an advanced electronic signature based on a qualified certificate. A qualified electronic signature needs the key on a smart card or token, which cannot be uploaded here.
            </SettingsDescription>

            {adding ? (
                <AddCertificateModal
                    onClose={() => setAdding(false)}
                    onAdded={(certificate) => {
                        replace(certificate);
                        setAdding(false);
                    }}
                />
            ) : null}
            {passwordFor ? (
                <SavePasswordModal
                    certificate={passwordFor}
                    onClose={() => setPasswordFor(null)}
                    onSaved={(certificate) => {
                        replace(certificate);
                        setPasswordFor(null);
                    }}
                />
            ) : null}
            <ConfirmPopup
                open={removing !== null}
                title="Remove this certificate?"
                message="The certificate and its private key are deleted from the server. Documents you have signed stay signed."
                confirmLabel="Remove"
                confirmVariant="danger"
                confirmStatus={removeBusy ? "loading" : "idle"}
                onCancel={() => setRemoving(null)}
                onConfirm={() => {
                    if (removing) void remove(removing);
                }}
            />
            {mfa.popup}
        </section>
    );
}

function AddCertificateModal({
    onClose,
    onAdded,
}: {
    onClose: () => void;
    onAdded: (certificate: SigningCertificate) => void;
}) {
    const input = useRef<HTMLInputElement>(null);
    const [file, setFile] = useState<File | null>(null);
    const [label, setLabel] = useState("");
    const [password, setPassword] = useState("");
    const [remember, setRemember] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const mfa = useMfaRetry();

    async function save() {
        if (!file || saving) return;
        setSaving(true);
        setError(null);
        try {
            onAdded(
                await addSigningCertificate({
                    fileBase64: await readFileAsBase64(file),
                    password,
                    label: label.trim() || null,
                    rememberPassword: remember,
                }),
            );
        } catch (cause) {
            if (!mfa.intercept(cause, () => void save()))
                setError(userFacingApiError(cause, "The certificate could not be added. Try again."));
        } finally {
            setSaving(false);
        }
    }

    return (
        <>
            <Modal
                open
                onClose={onClose}
                breadcrumbs={["Signing", "Add certificate"]}
                size="sm"
                className="h-auto"
                cancelAction={{ label: "Cancel", onClick: onClose, disabled: saving }}
                primaryAction={{
                    label: saving ? "Adding..." : "Add certificate",
                    onClick: () => void save(),
                    disabled: saving || !file,
                }}
            >
                <div className="space-y-4 pb-5">
                    <div>
                        <FieldLabel as="p">Certificate file</FieldLabel>
                        <input
                            ref={input}
                            type="file"
                            accept=".p12,.pfx,application/x-pkcs12"
                            className="hidden"
                            aria-label="Certificate file"
                            onChange={(event) => {
                                const picked = event.target.files?.[0] ?? null;
                                event.target.value = "";
                                if (!picked) return;
                                if (picked.size > MAX_CERTIFICATE_BYTES) {
                                    setFile(null);
                                    setError("The certificate file is too large. A .p12 or .pfx file is at most 100 KB.");
                                    return;
                                }
                                setError(null);
                                setFile(picked);
                            }}
                        />
                        <div className="flex min-w-0 flex-wrap items-center gap-3">
                            <PillButtonUI
                                tone="white"
                                size="sm"
                                disabled={saving}
                                onClick={() => input.current?.click()}
                            >
                                {file ? "Choose another file" : "Choose file"}
                            </PillButtonUI>
                            {file ? (
                                <span className="min-w-0 break-all text-sm text-gray-600">
                                    {file.name}
                                </span>
                            ) : null}
                        </div>
                    </div>
                    <div>
                        <FieldLabel htmlFor="signing-certificate-password">
                            Certificate password
                        </FieldLabel>
                        <InputUI
                            id="signing-certificate-password"
                            type="password"
                            autoComplete="off"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            className={`w-full ${authInputUIClassName}`}
                        />
                        <p className="mt-1.5 text-sm text-gray-500">
                            Leave it empty if the certificate has none.
                        </p>
                    </div>
                    <div>
                        <FieldLabel htmlFor="signing-certificate-label">
                            Name (optional)
                        </FieldLabel>
                        <InputUI
                            id="signing-certificate-label"
                            type="text"
                            maxLength={120}
                            value={label}
                            onChange={(event) => setLabel(event.target.value)}
                            className={`w-full ${authInputUIClassName}`}
                        />
                    </div>
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                            <p className="text-sm font-medium text-gray-700">
                                Remember the password
                            </p>
                            <p className="text-sm text-gray-500">
                                Saved encrypted on the server, so signing does not ask for it. Leave it off to type the password each time you sign.
                            </p>
                        </div>
                        <ToggleSwitchUI
                            checked={remember}
                            disabled={saving}
                            aria-label="Remember the password"
                            onCheckedChange={setRemember}
                        />
                    </div>
                    {error ? (
                        <p role="alert" className="text-sm text-red-600">
                            {error}
                        </p>
                    ) : null}
                </div>
            </Modal>
            {mfa.popup}
        </>
    );
}

function SavePasswordModal({
    certificate,
    onClose,
    onSaved,
}: {
    certificate: SigningCertificate;
    onClose: () => void;
    onSaved: (certificate: SigningCertificate) => void;
}) {
    const [password, setPassword] = useState("");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const mfa = useMfaRetry();

    async function save() {
        if (!password || saving) return;
        setSaving(true);
        setError(null);
        try {
            onSaved(await updateSigningCertificate(certificate.id, { password }));
        } catch (cause) {
            if (!mfa.intercept(cause, () => void save()))
                setError(userFacingApiError(cause, "The password could not be saved. Try again."));
        } finally {
            setSaving(false);
        }
    }

    return (
        <>
            <Modal
                open
                onClose={onClose}
                breadcrumbs={["Signing", "Save password"]}
                size="sm"
                className="h-auto"
                cancelAction={{ label: "Cancel", onClick: onClose, disabled: saving }}
                primaryAction={{
                    label: saving ? "Saving..." : "Save password",
                    onClick: () => void save(),
                    disabled: saving || !password,
                }}
            >
                <div className="space-y-4 pb-5">
                    <p className="text-sm text-gray-500">
                        The password is saved encrypted on the server, and signing with this certificate no longer asks for it.
                    </p>
                    <div>
                        <FieldLabel htmlFor="signing-saved-password">
                            Certificate password
                        </FieldLabel>
                        <InputUI
                            id="signing-saved-password"
                            type="password"
                            autoComplete="off"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            className={`w-full ${authInputUIClassName}`}
                        />
                    </div>
                    {error ? (
                        <p role="alert" className="text-sm text-red-600">
                            {error}
                        </p>
                    ) : null}
                </div>
            </Modal>
            {mfa.popup}
        </>
    );
}
