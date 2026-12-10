"use client";

import { useEffect, useState } from "react";
import { PillButtonUI } from "@mike/ui";
import { SigningAppearanceSection } from "@/app/components/settings/SigningAppearanceSection";
import { SigningCertificatesSection } from "@/app/components/settings/SigningCertificatesSection";
import { SigningTimestampSection } from "@/app/components/settings/SigningTimestampSection";
import { Disclosure } from "@/app/components/ui/disclosure";
import { getSigningSettings, type SigningSettings } from "@/app/lib/mikeApi";

const TIMESTAMPS_HASH = "#timestamps";

export default function SigningSettingsPage() {
    const [settings, setSettings] = useState<SigningSettings | null>(null);
    const [failed, setFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    // Settings search links straight to the timestamps, which sit under
    // Advanced: that link opens it.
    const [advancedOpen, setAdvancedOpen] = useState(false);

    useEffect(() => {
        const openForLink = () => {
            if (window.location.hash === TIMESTAMPS_HASH) setAdvancedOpen(true);
        };
        openForLink();
        window.addEventListener("hashchange", openForLink);
        return () => window.removeEventListener("hashchange", openForLink);
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        getSigningSettings(controller.signal)
            .then((loaded) => {
                if (!controller.signal.aborted) setSettings(loaded);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [attempt]);

    if (failed) {
        return (
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-red-600" role="alert">
                    Could not load your signing settings. Please try again.
                </p>
                <PillButtonUI
                    tone="white"
                    size="sm"
                    onClick={() => {
                        setFailed(false);
                        setAttempt((current) => current + 1);
                    }}
                >
                    Retry
                </PillButtonUI>
            </div>
        );
    }

    if (!settings) {
        return (
            <div className="space-y-8" aria-label="Loading signing settings">
                <div className="h-40 animate-pulse rounded-xl bg-app-surface" />
                <div className="h-56 animate-pulse rounded-xl bg-app-surface" />
                <div className="h-96 animate-pulse rounded-xl bg-app-surface" />
            </div>
        );
    }

    return (
        <div className="space-y-8">
            <SigningCertificatesSection
                certificates={settings.certificates}
                onChange={(certificates) =>
                    setSettings((current) =>
                        current ? { ...current, certificates } : current,
                    )
                }
            />
            <SigningAppearanceSection
                style={settings.style}
                image={settings.image}
                // The certificates in an answer to a settings save are as
                // fresh as the rest of it.
                onSaved={setSettings}
            />
            {/* Timestamps work without any setup, so their settings wait here. */}
            <Disclosure
                label="Advanced"
                open={advancedOpen}
                onOpenChange={setAdvancedOpen}
            >
                <SigningTimestampSection
                    timestamp={settings.timestamp}
                    addTimestamp={settings.add_timestamp}
                    onSaved={setSettings}
                />
            </Disclosure>
        </div>
    );
}
