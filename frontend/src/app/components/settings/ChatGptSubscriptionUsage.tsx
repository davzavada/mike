"use client";

import { PlanUsage } from "@/app/components/settings/PlanUsage";
import {
    getChatGptSubscriptionUsage,
    type ChatGptSubscriptionUsageWindow,
} from "@/app/lib/mikeApi";

const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * 60;

/** The window by its length, since plans differ in which limits they have. */
function windowLabel(window: ChatGptSubscriptionUsageWindow): string {
    const { minutes } = window;
    if (window.kind === "session") {
        if (minutes === 5 * HOUR_MINUTES) return "Current session (5 hours)";
        return "Current session";
    }
    if (minutes === null || minutes === 7 * DAY_MINUTES) return "This week";
    return "Current period";
}

/**
 * How much of the connected ChatGPT plan is used. The figures are OpenAI's,
 * read through Codex with the person's own sign-in; reading them sends no
 * prompt and uses none of the plan.
 */
export function ChatGptSubscriptionUsage() {
    return (
        <PlanUsage
            load={getChatGptSubscriptionUsage}
            label={windowLabel}
            emptyText="OpenAI reports no usage limits for this account."
        />
    );
}
