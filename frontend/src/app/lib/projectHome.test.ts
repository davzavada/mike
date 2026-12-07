import { describe, expect, it } from "vitest";
import type { Chat, Document } from "@/app/components/shared/types";
import { groupChatsByAge, recentDocuments } from "./projectHome";

const doc = (id: string, created_at: string | null, updated_at?: string | null) =>
    ({ id, filename: `${id}.pdf`, file_type: "pdf", created_at, updated_at }) as Document;
const chat = (id: string, created_at: string, updated_at?: string) =>
    ({ id, title: id, project_id: "p", user_id: "u", created_at, updated_at }) as Chat;

describe("recentDocuments", () => {
    it("orders by the latest of update and upload, newest first, and limits", () => {
        const docs = [
            doc("old", "2026-01-01T00:00:00Z"),
            doc("edited", "2025-01-01T00:00:00Z", "2026-12-06T00:00:00Z"),
            doc("new", "2026-12-01T00:00:00Z", null),
            doc("unknown", null),
        ];
        expect(recentDocuments(docs).map((d) => d.id)).toEqual([
            "edited",
            "new",
            "old",
            "unknown",
        ]);
        expect(recentDocuments(docs, 2).map((d) => d.id)).toEqual(["edited", "new"]);
    });
});

describe("groupChatsByAge", () => {
    it("splits chats into today, the previous seven days and older", () => {
        const now = new Date(2026, 11, 7, 15, 0);
        const at = (days: number, hour = 10) =>
            new Date(2026, 11, 7 - days, hour).toISOString();
        const groups = groupChatsByAge(
            [
                chat("week", at(3)),
                chat("today-late", at(0, 14)),
                chat("older", at(30)),
                chat("today-early", at(9), at(0, 8)),
            ],
            now,
        );
        expect(groups.map((g) => [g.label, g.chats.map((c) => c.id)])).toEqual([
            ["Today", ["today-late", "today-early"]],
            ["Previous 7 days", ["week"]],
            ["Older", ["older"]],
        ]);
    });

    it("leaves out empty groups", () => {
        expect(groupChatsByAge([])).toEqual([]);
    });
});
