"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import {
    Dropdown,
    DropdownContent,
    DropdownItem,
    DropdownTrigger,
    GlassCardUI,
    PillButtonUI,
    pillButtonUIClassName,
} from "@mike/ui";
import { useMfaRetry } from "@/app/hooks/useMfaRetry";
import {
    testSigningTimestamp,
    updateSigningSettings,
    type SigningSettings,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { SettingsHeading } from "./SettingsHeading";
import { SettingsRow } from "./SettingsRow";
import { SettingsDescription, SettingsLabel } from "./SettingsText";
import { SettingsTextInput } from "./SettingsTextInput";

/**
 * Addresses of timestamp authorities people here are likely to use. The
 * qualified ones need an account with the provider; the free ones issue
 * timestamps that are not qualified.
 */
export const TIMESTAMP_AUTHORITY_PRESETS = [
    {
        label: "PostSignum, prepaid package",
        url: "https://www3.postsignum.cz/TSS/TSS_user/",
    },
    {
        label: "PostSignum, flat rate",
        url: "https://tsa.postsignum.cz:444/TSS/HttpTspServer/",
    },
    {
        label: "PostSignum, test only",
        url: "https://demo.postsignum.cz:444/DEMO-TSS/HttpTspServer/",
    },
    {
        label: "DigiCert, free and not qualified",
        url: "http://timestamp.digicert.com",
    },
    {
        label: "Sectigo, free and not qualified",
        url: "http://timestamp.sectigo.com",
    },
] as const;

/**
 * The timestamp authority (RFC 3161) signatures get their timestamps from:
 * its address and, for a paid service, the account's name and password.
 */
export function SigningTimestampSection({
    timestamp,
    onSaved,
}: {
    timestamp: SigningSettings["timestamp"];
    onSaved: (settings: SigningSettings) => void;
}) {
    const [url, setUrl] = useState(timestamp.url ?? "");
    const [username, setUsername] = useState(timestamp.username ?? "");
    // Empty keeps the stored password; a typed one replaces it.
    const [password, setPassword] = useState("");
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<string | null>(null);
    const mfa = useMfaRetry();

    const dirty =
        url.trim() !== (timestamp.url ?? "") ||
        username.trim() !== (timestamp.username ?? "") ||
        password !== "";
    const busy = saving || testing;

    async function save(removePassword = false) {
        setSaving(true);
        setError(null);
        setStatus(null);
        try {
            const saved = await updateSigningSettings({
                timestamp: {
                    url: url.trim() || null,
                    username: username.trim() || null,
                    ...(removePassword
                        ? { password: null }
                        : password
                          ? { password }
                          : {}),
                },
            });
            setUrl(saved.timestamp.url ?? "");
            setUsername(saved.timestamp.username ?? "");
            setPassword("");
            onSaved(saved);
            setStatus("Saved.");
        } catch (cause) {
            if (!mfa.intercept(cause, () => void save(removePassword)))
                setError(userFacingApiError(cause, "The timestamp settings could not be saved. Try again."));
        } finally {
            setSaving(false);
        }
    }

    async function test() {
        setTesting(true);
        setError(null);
        setStatus(null);
        try {
            const { time } = await testSigningTimestamp();
            setStatus(
                `The authority answered with a timestamp of ${new Date(time).toLocaleString()}.`,
            );
        } catch (cause) {
            if (!mfa.intercept(cause, () => void test()))
                setError(userFacingApiError(cause, "The timestamp authority could not be tested. Try again."));
        } finally {
            setTesting(false);
        }
    }

    return (
        <section className="space-y-3">
            <SettingsHeading id="timestamps">Timestamps</SettingsHeading>
            <SettingsDescription>
                A timestamp proves when a document was signed and keeps the signature verifiable after the certificate expires. Qualified timestamps come from a paid service such as PostSignum or I.CA.
            </SettingsDescription>
            <GlassCardUI>
                <SettingsRow layout="stacked">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <label
                            htmlFor="signing-tsa-url"
                            className="text-sm font-medium text-gray-700"
                        >
                            Address of the timestamp authority
                        </label>
                        <Dropdown>
                            <DropdownTrigger asChild>
                                {/* A native button: the trigger needs a ref. */}
                                <button
                                    type="button"
                                    disabled={busy}
                                    className={pillButtonUIClassName({
                                        tone: "white",
                                        size: "sm",
                                    })}
                                >
                                    Choose a provider
                                    <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                </button>
                            </DropdownTrigger>
                            <DropdownContent align="end" sideOffset={6}>
                                {TIMESTAMP_AUTHORITY_PRESETS.map((preset) => (
                                    <DropdownItem
                                        key={preset.url}
                                        onSelect={() => {
                                            setUrl(preset.url);
                                            setStatus(null);
                                        }}
                                    >
                                        {preset.label}
                                    </DropdownItem>
                                ))}
                            </DropdownContent>
                        </Dropdown>
                    </div>
                    <SettingsTextInput
                        id="signing-tsa-url"
                        type="url"
                        inputMode="url"
                        autoComplete="off"
                        placeholder="https://"
                        value={url}
                        disabled={busy}
                        onChange={(event) => setUrl(event.target.value)}
                    />
                </SettingsRow>
                <SettingsRow layout="stacked">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="min-w-0 space-y-2">
                            <label
                                htmlFor="signing-tsa-username"
                                className="text-sm font-medium text-gray-700"
                            >
                                User name
                            </label>
                            <SettingsTextInput
                                id="signing-tsa-username"
                                type="text"
                                autoComplete="off"
                                value={username}
                                disabled={busy}
                                onChange={(event) => setUsername(event.target.value)}
                            />
                        </div>
                        <div className="min-w-0 space-y-2">
                            <label
                                htmlFor="signing-tsa-password"
                                className="text-sm font-medium text-gray-700"
                            >
                                Password
                            </label>
                            <SettingsTextInput
                                id="signing-tsa-password"
                                type="password"
                                autoComplete="new-password"
                                placeholder={
                                    timestamp.password_stored ? "Saved" : undefined
                                }
                                value={password}
                                disabled={busy}
                                onChange={(event) => setPassword(event.target.value)}
                            />
                        </div>
                    </div>
                    <SettingsDescription>
                        Leave the name and password empty for a service that needs no account.
                    </SettingsDescription>
                </SettingsRow>
                <SettingsRow>
                    <div className="min-w-0 space-y-1">
                        <SettingsLabel>Try it</SettingsLabel>
                        <SettingsDescription>
                            Asks the saved authority for one timestamp. A paid service counts it like any other.
                        </SettingsDescription>
                        {error ? (
                            <p role="alert" className="text-xs text-red-600">
                                {error}
                            </p>
                        ) : null}
                        {status ? (
                            <p role="status" className="text-xs text-gray-600">
                                {status}
                            </p>
                        ) : null}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                        {timestamp.password_stored ? (
                            <PillButtonUI
                                tone="white"
                                size="sm"
                                disabled={busy}
                                onClick={() => void save(true)}
                            >
                                Remove saved password
                            </PillButtonUI>
                        ) : null}
                        <PillButtonUI
                            tone="white"
                            size="sm"
                            disabled={busy || dirty || !timestamp.url}
                            loading={testing}
                            onClick={() => void test()}
                        >
                            Test
                        </PillButtonUI>
                        <PillButtonUI
                            tone="blue"
                            size="sm"
                            disabled={busy || !dirty}
                            loading={saving}
                            onClick={() => void save()}
                        >
                            Save
                        </PillButtonUI>
                    </div>
                </SettingsRow>
            </GlassCardUI>
            {mfa.popup}
        </section>
    );
}
