"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";

import { PillButtonUI } from "@mike/ui";
import { ChatGptSubscriptionUsage } from "@/app/components/settings/ChatGptSubscriptionUsage";
import { ConnectorCard } from "@/app/components/settings/ConnectorCard";
import { SettingsHeading } from "@/app/components/settings/SettingsHeading";
import { SettingsDescription } from "@/app/components/settings/SettingsText";
import { MfaVerificationPopup } from "@/app/components/popups/MfaVerificationPopup";
import { useUserProfile } from "@/app/contexts/UserProfileContext";
import {
    cancelChatGptSubscriptionLogin,
    disconnectChatGptSubscription,
    getChatGptSubscription,
    isMfaRequiredError,
    startChatGptSubscriptionLogin,
    type ChatGptSubscriptionStatus,
} from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";

type Action = "connect" | "cancel" | "disconnect";

/** How often a waiting sign-in is asked whether the code was entered. */
const POLL_MS = 3000;

/**
 * Settings → API Keys: the person's own ChatGPT subscription.
 *
 * Signing in happens at OpenAI. Mike shows the page and the one-time code
 * Codex offers, and asks until Codex has seen the code entered; it never
 * sees a password. Renders nothing on a deployment without the feature, so
 * the page looks exactly as it does upstream.
 */
export function ChatGptSubscriptionSection() {
    const { reloadProfile } = useUserProfile();
    const [status, setStatus] = useState<ChatGptSubscriptionStatus | null>(
        null,
    );
    const [busy, setBusy] = useState<Action | null>(null);
    const [copied, setCopied] = useState(false);
    const [pendingMfa, setPendingMfa] = useState<Action | null>(null);

    useEffect(() => {
        let cancelled = false;
        getChatGptSubscription()
            .then((next) => {
                if (!cancelled) setStatus(next);
            })
            // An older or differently configured server has no such route:
            // the section simply stays hidden.
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, []);

    const signingIn =
        !!status?.available && !status.connected && status.loginUrl !== null;

    useEffect(() => {
        if (!signingIn) return;
        let cancelled = false;
        const timer = setInterval(() => {
            getChatGptSubscription()
                .then(async (next) => {
                    if (cancelled) return;
                    setStatus(next);
                    // The model pickers read availability from the profile.
                    if (next.connected) await reloadProfile();
                })
                // One missed answer is not the end of the sign-in.
                .catch(() => undefined);
        }, POLL_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [signingIn, reloadProfile]);

    const run = useCallback(
        async (action: Action) => {
            setBusy(action);
            try {
                const next =
                    action === "connect"
                        ? await startChatGptSubscriptionLogin()
                        : action === "cancel"
                          ? await cancelChatGptSubscriptionLogin()
                          : await disconnectChatGptSubscription();
                setStatus(next);
                setCopied(false);
                if (action === "disconnect") await reloadProfile();
            } catch (error) {
                if (isMfaRequiredError(error)) setPendingMfa(action);
                else
                    notifyError(error, {
                        action:
                            action === "disconnect"
                                ? "disconnect your ChatGPT subscription"
                                : "connect your ChatGPT subscription",
                    });
            } finally {
                setBusy(null);
            }
        },
        [reloadProfile],
    );

    const copyCode = useCallback(async () => {
        if (!status?.loginCode) return;
        try {
            await navigator.clipboard.writeText(status.loginCode);
            setCopied(true);
        } catch {
            // The code stays on the page to be read or selected.
        }
    }, [status?.loginCode]);

    if (!status?.available) return null;

    const detail = status.connected
        ? [status.account, status.plan ? `${status.plan} plan` : null]
              .filter(Boolean)
              .join(", ") || "Connected"
        : "Not connected";

    return (
        <section
            aria-labelledby="byok-chatgpt-subscription"
            className="@container space-y-3"
        >
            <SettingsHeading id="byok-chatgpt-subscription">
                ChatGPT Subscription
            </SettingsHeading>
            <SettingsDescription>
                Run OpenAI models on your own ChatGPT plan instead of an API
                key. You sign in at OpenAI; usage counts against your
                plan&apos;s limits. A saved OpenAI API key takes precedence.
            </SettingsDescription>
            <div className="grid grid-cols-1 gap-3 @min-[32rem]:grid-cols-2">
                <ConnectorCard
                    kind="subscription"
                    name="ChatGPT"
                    detail={detail}
                    icon={
                        <Image
                            src="/icons/providers/openai.svg"
                            alt=""
                            width={28}
                            height={28}
                            className="dark:invert"
                        />
                    }
                    action={
                        status.connected ? (
                            <PillButtonUI
                                tone="white"
                                size="sm"
                                loading={busy === "disconnect"}
                                disabled={busy !== null}
                                onClick={() => void run("disconnect")}
                            >
                                Disconnect
                            </PillButtonUI>
                        ) : (
                            <PillButtonUI
                                tone="blue"
                                size="sm"
                                loading={busy === "connect"}
                                disabled={busy !== null}
                                onClick={() => void run("connect")}
                            >
                                {signingIn ? "Restart" : "Connect"}
                            </PillButtonUI>
                        )
                    }
                />
            </div>
            {status.connected ? <ChatGptSubscriptionUsage /> : null}
            {signingIn ? (
                <div className="max-w-xl space-y-3">
                    <SettingsDescription>
                        1.{" "}
                        <a
                            href={status.loginUrl ?? undefined}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-blue-600 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                        >
                            Open the ChatGPT sign-in page
                        </a>{" "}
                        and sign in. 2. Enter this code there:
                    </SettingsDescription>
                    <div className="flex flex-wrap items-center gap-3">
                        <output
                            aria-label="Sign-in code"
                            className="font-mono text-xl font-semibold tracking-widest break-all text-gray-900 select-all"
                        >
                            {status.loginCode}
                        </output>
                        <PillButtonUI
                            tone="white"
                            size="sm"
                            disabled={busy !== null}
                            onClick={() => void copyCode()}
                        >
                            {copied ? "Copied" : "Copy code"}
                        </PillButtonUI>
                        <PillButtonUI
                            tone="white"
                            size="sm"
                            loading={busy === "cancel"}
                            disabled={busy !== null}
                            onClick={() => void run("cancel")}
                        >
                            Cancel
                        </PillButtonUI>
                    </div>
                    <SettingsDescription>
                        <span role="status">
                            Waiting for you to enter the code. It is valid
                            for 15 minutes.
                        </span>{" "}
                        If OpenAI refuses the code, allow device code sign-in
                        in your ChatGPT security settings first.
                    </SettingsDescription>
                </div>
            ) : status.loginFailed && !status.connected ? (
                <SettingsDescription>
                    <span role="status">
                        The sign-in did not complete. Start it again.
                    </span>
                </SettingsDescription>
            ) : null}
            <MfaVerificationPopup
                open={pendingMfa !== null}
                onCancel={() => setPendingMfa(null)}
                onVerified={() => {
                    const action = pendingMfa;
                    setPendingMfa(null);
                    if (action) void run(action);
                }}
            />
        </section>
    );
}
