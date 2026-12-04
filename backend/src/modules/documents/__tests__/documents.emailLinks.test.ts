import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    ensureDocumentAccess: vi.fn(),
}));

vi.mock("../documents.access", () => ({
    ensureDocumentAccess: mocks.ensureDocumentAccess,
}));

vi.mock("../../../lib/documentVersions", () => ({
    // Stands in for the version lookup: names each row after its id.
    attachActiveVersionPaths: vi.fn(async (_db: unknown, rows: Array<Record<string, unknown>>) => {
        for (const row of rows) {
            row.filename = `${row.id}.pdf`;
            row.file_type = "pdf";
        }
        return rows;
    }),
}));

import { getEmailLinks } from "../documents.emailLinks";

function dbWithChildren(children: Array<Record<string, unknown>>) {
    const query = {
        select: () => query,
        eq: () => query,
        is: () => query,
        order: () => query,
        limit: () => Promise.resolve({ data: children, error: null }),
    };
    return { from: vi.fn(() => query) };
}

const child = (id: string) => ({
    id,
    status: "ready",
    created_at: "2026-12-04T00:00:00Z",
    current_version_id: `${id}-v1`,
});

describe("getEmailLinks", () => {
    beforeEach(() => {
        mocks.ensureDocumentAccess.mockReset();
    });

    it("lists the attachments the caller may open, and no parent for an email", async () => {
        mocks.ensureDocumentAccess.mockImplementation(async (id: string) =>
            id === "moved"
                ? { ok: false, kind: "forbidden" }
                : { ok: true, doc: { id, email_parent_document_id: null } },
        );
        const result = await getEmailLinks(
            "email",
            "user",
            "user@example.com",
            dbWithChildren([child("a"), child("moved"), child("b")]) as never,
        );
        expect(result).toEqual({
            ok: true,
            links: {
                parent: null,
                attachments: [
                    { id: "a", filename: "a.pdf", file_type: "pdf", status: "ready" },
                    { id: "b", filename: "b.pdf", file_type: "pdf", status: "ready" },
                ],
            },
        });
    });

    it("names the email an attachment came from", async () => {
        mocks.ensureDocumentAccess.mockImplementation(async (id: string) =>
            id === "attachment"
                ? { ok: true, doc: { id, email_parent_document_id: "email" } }
                : { ok: true, doc: child(id) },
        );
        const result = await getEmailLinks(
            "attachment",
            "user",
            undefined,
            dbWithChildren([]) as never,
        );
        expect(result).toEqual({
            ok: true,
            links: {
                parent: { id: "email", filename: "email.pdf", file_type: "pdf", status: "ready" },
                attachments: [],
            },
        });
    });

    it("refuses a document the caller cannot open", async () => {
        mocks.ensureDocumentAccess.mockResolvedValue({ ok: false, kind: "forbidden" });
        await expect(
            getEmailLinks("email", "user", undefined, dbWithChildren([]) as never),
        ).resolves.toEqual({ ok: false, kind: "forbidden" });
    });
});
