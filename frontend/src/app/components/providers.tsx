"use client";

import { Suspense, useEffect, useLayoutEffect } from "react";
import { AuthProvider, useAuth } from "@/app/contexts/AuthContext";
import { UserProfileProvider } from "@/app/contexts/UserProfileContext";
import { MfaLoginGate } from "@/app/components/shared/MfaLoginGate";
import { FullScreenLoader } from "@/app/components/shared/FullScreenLoader";
import { OnboardingGate } from "@/app/components/auth/OnboardingGate";
import { useInputModality } from "@/app/hooks/useInputModality";
import { AppToasts } from "@/app/components/ui/toast";
import { SignDocumentHost } from "@/app/components/signing/SignDocumentHost";
import {
    applyFontPreference,
    getFontPreference,
} from "@/app/lib/fontPreference";
import {
    applyInterfaceLanguage,
    getInterfaceLanguage,
} from "@/app/lib/i18n/interfaceLanguage";
import { startAccountUiPreferencesSync } from "@/app/lib/accountUiPreferences";

/** Keeps Settings → Appearance with the signed-in account. */
function AccountUiPreferencesSync() {
    const userId = useAuth().user?.id ?? null;
    useEffect(
        () => (userId ? startAccountUiPreferencesSync(userId) : undefined),
        [userId],
    );
    return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
    useInputModality();
    // The cached font choice (Settings → Appearance), before first paint.
    useLayoutEffect(() => {
        applyFontPreference(getFontPreference());
    }, []);
    // This browser's interface language (Settings → Appearance). It runs
    // once the page has hydrated: the server renders English.
    useLayoutEffect(() => {
        void applyInterfaceLanguage(getInterfaceLanguage());
    }, []);
    return (
        <AuthProvider>
            <AccountUiPreferencesSync />
            <UserProfileProvider>
                <Suspense fallback={<FullScreenLoader />}>
                    <MfaLoginGate>
                        <OnboardingGate>{children}</OnboardingGate>
                    </MfaLoginGate>
                </Suspense>
                <SignDocumentHost />
                <AppToasts />
            </UserProfileProvider>
        </AuthProvider>
    );
}
