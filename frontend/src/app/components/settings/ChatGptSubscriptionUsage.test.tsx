import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatGptSubscriptionUsage as Usage } from "@/app/lib/mikeApi";
import { ChatGptSubscriptionUsage } from "./ChatGptSubscriptionUsage";

const api = vi.hoisted(() => ({ usage: vi.fn() }));

vi.mock("@/app/lib/mikeApi", async (original) => ({
    ...(await original<typeof import("@/app/lib/mikeApi")>()),
    getChatGptSubscriptionUsage: api.usage,
}));

const usage = (windows: Usage["windows"]): Usage => ({
    checkedAt: "2026-12-10T13:00:00Z",
    windows,
});

describe("ChatGptSubscriptionUsage", () => {
    beforeEach(() => api.usage.mockReset());

    it("shows the session and the week with their share used", async () => {
        api.usage.mockResolvedValue(
            usage([
                {
                    kind: "session",
                    minutes: 300,
                    usedPercent: 41.6,
                    resetsAt: "2099-01-05T18:00:00Z",
                },
                { kind: "week", minutes: 10_080, usedPercent: 12, resetsAt: null },
            ]),
        );
        render(<ChatGptSubscriptionUsage />);

        expect(
            await screen.findByRole("progressbar", {
                name: "Current session (5 hours)",
            }),
        ).toHaveAttribute("aria-valuenow", "42");
        expect(screen.getByText(/^Resets .+ at /)).toBeInTheDocument();
        expect(
            screen.getByRole("progressbar", { name: "This week" }),
        ).toHaveAttribute("aria-valuenow", "12");
    });

    it("does not claim a length OpenAI did not report", async () => {
        api.usage.mockResolvedValue(
            usage([
                { kind: "session", minutes: 180, usedPercent: 5, resetsAt: null },
                { kind: "week", minutes: 43_200, usedPercent: 9, resetsAt: null },
            ]),
        );
        render(<ChatGptSubscriptionUsage />);
        expect(
            await screen.findByRole("progressbar", { name: "Current session" }),
        ).toBeInTheDocument();
        expect(
            screen.getByRole("progressbar", { name: "Current period" }),
        ).toBeInTheDocument();
    });

    it("says so when the account has no limits to show", async () => {
        api.usage.mockResolvedValue(usage([]));
        render(<ChatGptSubscriptionUsage />);
        expect(
            await screen.findByText(
                "OpenAI reports no usage limits for this account.",
            ),
        ).toBeInTheDocument();
    });
});
