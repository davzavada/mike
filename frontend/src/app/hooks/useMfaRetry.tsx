"use client";

import { useCallback, useState, type ReactNode } from "react";
import { MfaVerificationPopup } from "@/app/components/popups/MfaVerificationPopup";
import { isMfaRequiredError } from "@/app/lib/mikeApi";

/**
 * For actions the server guards with a second factor. `intercept` takes the
 * failure of such an action: when it is the "verify first" answer, the popup
 * opens and the action runs again once the person has verified.
 */
export function useMfaRetry(): {
    /** True when the error was the MFA step-up and the popup took over. */
    intercept: (error: unknown, again: () => void) => boolean;
    /** Render once, anywhere in the component. */
    popup: ReactNode;
} {
    const [again, setAgain] = useState<(() => void) | null>(null);

    const intercept = useCallback((error: unknown, retry: () => void) => {
        if (!isMfaRequiredError(error)) return false;
        setAgain(() => retry);
        return true;
    }, []);

    const popup = (
        <MfaVerificationPopup
            open={again !== null}
            onCancel={() => setAgain(null)}
            onVerified={() => {
                const retry = again;
                setAgain(null);
                retry?.();
            }}
        />
    );

    return { intercept, popup };
}
