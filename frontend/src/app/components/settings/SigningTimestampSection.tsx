"use client";

import { useState } from "react";
import { GlassCardUI, PillButtonUI, ToggleSwitchUI } from "@mike/ui";
import { ModalSegmentedToggle } from "@/app/components/modals/ModalSegmentedToggle";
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

type AuthorityChoice = "default" | "custom";

const AUTHORITY_CHOICES: { value: AuthorityChoice; label: string }[] = [
    { value: "default", label: "Sectigo, qualified" },
    { value: "custom", label: "Custom" },
];

/**
 * Whether signatures get a timestamp, and the authority (RFC 3161) it comes
 * from: Sectigo's qualified service unless the person enters an authority of
 * their own, with the account's name and password for a paid one.
 */
export function SigningTimestampSection({
    timestamp,
    addTimestamp,
    onSaved,
}: {
    timestamp: SigningSettings["timestamp"];
    addTimestamp: boolean;
    onSaved: (settings: SigningSettings) => void;
}) {
    const savedChoice: AuthorityChoice = timestamp.url ? "custom" : "default";
    const [choice, setChoice] = useState<AuthorityChoice>(savedChoice);
    const [url, setUrl] = useState(timestamp.url ?? "");
    const [username, setUsername] = useState(timestamp.username ?? "");
    // Empty keeps the stored password; a typed one replaces it.
    const [password, setPassword] = useState("");
    const [saving, setSaving] = useState(false);
    const [testing, setTesting] = useState(false);
    // The switch shows the choice at once and goes back if saving fails.
    const [adding, setAdding] = useState(addTimestamp);
    const [switching, setSwitching] = useState(false);
    const [switchError, setSwitchError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [status, setStatus] = useState<string | null>(null);
    const mfa = useMfaRetry();

    const custom = choice === "custom";
    const dirty =
        choice !== savedChoice ||
        (custom &&
            (url.trim() !== (timestamp.url ?? "") ||
                username.trim() !== (timestamp.username ?? "") ||
                password !== ""));
    const busy = saving || testing;

    async function save(removePassword = false) {
        setSaving(true);
        setError(null);
        setStatus(null);
        try {
            const saved = await updateSigningSettings({
                timestamp: custom
                    ? {
                          url: url.trim(),
                          username: username.trim() || null,
                          ...(removePassword
                              ? { password: null }
                              : password
                                ? { password }
                                : {}),
                      }
                    : { url: null, username: null },
            });
            setChoice(saved.timestamp.url ? "custom" : "default");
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

    async function setAutomatic(next: boolean) {
        setAdding(next);
        setSwitching(true);
        setSwitchError(null);
        try {
            const saved = await updateSigningSettings({ add_timestamp: next });
            setAdding(saved.add_timestamp);
            onSaved(saved);
        } catch (cause) {
            if (!mfa.intercept(cause, () => void setAutomatic(next))) {
                setAdding(!next);
                setSwitchError(
                    userFacingApiError(cause, "The timestamp settings could not be saved. Try again."),
                );
            }
        } finally {
            setSwitching(false);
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
                A timestamp proves when a document was signed and keeps the signature verifiable after the certificate expires.
            </SettingsDescription>
            <GlassCardUI>
                <SettingsRow>
                    <div className="min-w-0 space-y-1">
                        <SettingsLabel>Add a timestamp to every signature</SettingsLabel>
                        <SettingsDescription>
                            You are not asked when you sign. Turn this off to sign without a timestamp.
                        </SettingsDescription>
                        {switchError ? (
                            <p role="alert" className="text-xs text-red-600">
                                {switchError}
                            </p>
                        ) : null}
                    </div>
                    <ToggleSwitchUI
                        checked={adding}
                        disabled={switching}
                        aria-label="Add a timestamp to every signature"
                        onCheckedChange={(next) => void setAutomatic(next)}
                    />
                </SettingsRow>
                <SettingsRow layout="stacked">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <SettingsLabel>Timestamp authority</SettingsLabel>
                        <div role="group" aria-label="Timestamp authority">
                            <ModalSegmentedToggle
                                value={choice}
                                onChange={(next) => {
                                    setChoice(next);
                                    setStatus(null);
                                    setError(null);
                                }}
                                options={AUTHORITY_CHOICES}
                                disabled={busy}
                                size="sm"
                                surface="flat"
                            />
                        </div>
                    </div>
                    {custom ? (
                        <div className="space-y-2">
                            <label
                                htmlFor="signing-tsa-url"
                                className="text-sm font-medium text-gray-700"
                            >
                                Address of the timestamp authority
                            </label>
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
                        </div>
                    ) : (
                        <div className="space-y-1">
                            <SettingsDescription>
                                Qualified timestamps from Sectigo. No account is needed.
                            </SettingsDescription>
                            <p className="break-all text-sm text-gray-700">
                                {timestamp.default_url}
                            </p>
                            <SettingsDescription>
                                Sectigo asks for at least 15 seconds between two timestamps. A second one inside that time waits for its turn.
                            </SettingsDescription>
                        </div>
                    )}
                </SettingsRow>
                {custom ? (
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
                ) : null}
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
                        {custom && timestamp.password_stored ? (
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
                            disabled={busy || dirty}
                            loading={testing}
                            onClick={() => void test()}
                        >
                            Test
                        </PillButtonUI>
                        <PillButtonUI
                            tone="blue"
                            size="sm"
                            disabled={busy || !dirty || (custom && !url.trim())}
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
