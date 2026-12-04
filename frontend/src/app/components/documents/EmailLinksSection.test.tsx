import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Document } from "@/app/components/shared/types";
import { getEmailLinks } from "@/app/lib/mikeApi";
import { EmailLinksSection, hasEmailLinks } from "./EmailLinksSection";

vi.mock("@/app/lib/mikeApi", () => ({
    getEmailLinks: vi.fn(),
}));

function doc(overrides: Partial<Document>): Document {
    return {
        id: "email",
        project_id: "p",
        filename: "smlouva.eml",
        file_type: "eml",
        storage_path: null,
        pdf_storage_path: null,
        size_bytes: null,
        page_count: null,
        structure_tree: null,
        status: "ready",
        created_at: null,
        ...overrides,
    } as Document;
}

describe("hasEmailLinks", () => {
    it("is true for an email with separate attachments and for an attachment", () => {
        expect(hasEmailLinks(doc({ email_attachments_separate: true }))).toBe(true);
        expect(
            hasEmailLinks(doc({ file_type: "pdf", email_parent_document_id: "email" })),
        ).toBe(true);
    });

    it("is false for an older email and an ordinary document", () => {
        expect(hasEmailLinks(doc({ email_attachments_separate: false }))).toBe(false);
        expect(hasEmailLinks(doc({ file_type: "pdf" }))).toBe(false);
    });
});

describe("EmailLinksSection", () => {
    beforeEach(() => {
        vi.mocked(getEmailLinks).mockReset();
    });

    it("lists an email's attachments and opens one", async () => {
        vi.mocked(getEmailLinks).mockResolvedValue({
            parent: null,
            attachments: [
                { id: "a", filename: "smlouva.pdf", file_type: "pdf", status: "ready" },
                { id: "b", filename: "příloha 2.docx", file_type: "docx", status: "ready" },
            ],
        });
        const onOpenDocument = vi.fn();
        render(
            <EmailLinksSection
                doc={doc({ email_attachments_separate: true })}
                onOpenDocument={onOpenDocument}
            />,
        );

        fireEvent.click(await screen.findByRole("button", { name: "příloha 2.docx" }));
        expect(onOpenDocument).toHaveBeenCalledWith("b");
        expect(screen.getByRole("region", { name: "Attachments" })).toBeInTheDocument();
    });

    it("names the email an attachment came from", async () => {
        vi.mocked(getEmailLinks).mockResolvedValue({
            parent: { id: "email", filename: "smlouva.eml", file_type: "eml", status: "ready" },
            attachments: [],
        });
        render(
            <EmailLinksSection
                doc={doc({ id: "a", file_type: "pdf", email_parent_document_id: "email" })}
                onOpenDocument={vi.fn()}
            />,
        );

        expect(
            await screen.findByRole("button", { name: "smlouva.eml" }),
        ).toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "Attached to email" })).toBeInTheDocument();
    });

    it("offers a retry when the links cannot be loaded", async () => {
        vi.mocked(getEmailLinks)
            .mockRejectedValueOnce(new Error("boom"))
            .mockResolvedValueOnce({
                parent: null,
                attachments: [{ id: "a", filename: "a.pdf", file_type: "pdf", status: "ready" }],
            });
        render(
            <EmailLinksSection
                doc={doc({ email_attachments_separate: true })}
                onOpenDocument={vi.fn()}
            />,
        );

        fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
        expect(await screen.findByRole("button", { name: "a.pdf" })).toBeInTheDocument();
    });

    it("shows nothing for an attachment whose email the caller cannot open", async () => {
        vi.mocked(getEmailLinks).mockResolvedValue({ parent: null, attachments: [] });
        const { container } = render(
            <EmailLinksSection
                doc={doc({ id: "a", file_type: "pdf", email_parent_document_id: "email" })}
                onOpenDocument={vi.fn()}
            />,
        );
        await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
    });
});
