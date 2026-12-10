"use client";

import { PlanUsage } from "@/app/components/settings/PlanUsage";
import {
    getClaudeSubscriptionUsage,
    type ClaudeSubscriptionUsageWindow,
} from "@/app/lib/mikeApi";

function windowLabel(window: ClaudeSubscriptionUsageWindow): string {
    if (window.kind === "session") return "Current session (5 hours)";
    if (window.kind === "week") return "This week, all models";
    return `This week, ${window.model ?? "one model"}`;
}

/**
 * How much of the connected Claude plan is used. The figures are Anthropic's,
 * read through Claude Code with the person's own sign-in; reading them sends
 * no prompt and uses none of the plan.
 */
export function ClaudeSubscriptionUsage() {
    return (
        <PlanUsage
            load={getClaudeSubscriptionUsage}
            label={windowLabel}
            emptyText="Anthropic reports no usage limits for this account."
        />
    );
}
