import { describe, expect, it } from "vitest";

import type { PanelDocument } from "@/app/components/shared/types";
import { panelDocumentAtVersion } from "./panelDocumentAtVersion";
import type { DocumentVersion } from "./mikeApi";

const document = {
    id: "d1",
    title: "Smlouva.docx",
    type: "docx",
    quotes: [{ quote: "x" }],
} as unknown as PanelDocument;

const version = (overrides: Partial<DocumentVersion>): DocumentVersion => ({
    id: "v2",
    version_number: 2,
    source: "upload",
    created_at: "2026-12-01T00:00:00Z",
    filename: null,
    ...overrides,
});

describe("panelDocumentAtVersion", () => {
    it("shows the version's own name and type, without the quotes of another version", () => {
        const shown = panelDocumentAtVersion(
            document,
            version({ filename: "Smlouva.pdf", file_type: "pdf" }),
        );
        expect(shown).toMatchObject({
            title: "Smlouva.pdf",
            type: "pdf",
            version_id: "v2",
            version_number: 2,
            quotes: [],
        });
    });

    it("keeps the document's title when the version has no name", () => {
        expect(panelDocumentAtVersion(document, version({})).title).toBe("Smlouva.docx");
    });
});
