import { describe, expect, it } from "vitest";
import { tableDb } from "../../__tests__/helpers/tableDb";
import { attachWordSessions, reservedInWord } from "../wordReservations";

const soon = () => new Date(Date.now() + 60_000).toISOString();
const store = (rows: Record<string, unknown>[], options = {}) =>
    tableDb(
        {
            document_word_sessions: rows,
            user_profiles: [
                { user_id: "anna", display_name: "Anna", email: "anna@example.com" },
            ],
        },
        options,
    );
const held = (over = {}) => ({
    id: "s1",
    document_id: "doc",
    user_id: "anna",
    locked_at: "2026-12-22T10:00:00.000Z",
    lock_expires_at: soon(),
    ...over,
});

describe("reservedInWord", () => {
    it("counts only a reservation that has not run out", async () => {
        expect(await reservedInWord(store([held()]).db, ["doc"])).toBe(true);
        expect(await reservedInWord(store([held()]).db, ["other"])).toBe(false);
        for (const lock_expires_at of [null, "2020-01-01T00:00:00.000Z"])
            expect(
                await reservedInWord(store([held({ lock_expires_at })]).db, ["doc"]),
            ).toBe(false);
    });

    it("does not answer no when it cannot tell", async () => {
        const { db } = store([], { failSelects: ["document_word_sessions"] });
        await expect(reservedInWord(db, ["doc"])).rejects.toThrow();
    });
});

describe("attachWordSessions", () => {
    it("names who has the document open and since when", async () => {
        const docs = [{ id: "doc" }, { id: "free" }];
        await attachWordSessions(store([held()]).db, docs);
        expect(docs).toEqual([
            {
                id: "doc",
                word_session: {
                    user_id: "anna",
                    user_name: "Anna",
                    since: "2026-12-22T10:00:00.000Z",
                },
            },
            { id: "free", word_session: null },
        ]);
    });

    it("leaves the list usable when the lookup fails", async () => {
        const docs = [{ id: "doc" }];
        const { db } = store([], { failSelects: ["document_word_sessions"] });
        expect(await attachWordSessions(db, docs)).toEqual([{ id: "doc", word_session: null }]);
    });
});
