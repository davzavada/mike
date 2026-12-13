import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/app/lib/mikeApi", () => ({ resolveDocumentEdit: vi.fn() }));

import { EditCard, formatChangeLabel } from "./EditCard";

const annotation = {
    edit_id: "e1", document_id: "d1", version_id: "v1", change_id: "c1",
    deleted_text: "", inserted_text: "", status: "pending" as const,
};

it("names a formatting change by what it set and on how many paragraphs", () => {
    expect(formatChangeLabel({ alignment: "justify", paragraphs: 42 })).toBe("Justified: 42 paragraphs");
    expect(formatChangeLabel({ alignment: "center", paragraphs: 1 })).toBe("Centered: 1 paragraph");
    expect(formatChangeLabel({ font: "Times New Roman", paragraphs: 68 })).toBe("68 paragraphs");
});

it("shows the font of a font change instead of a text diff", () => {
    render(<EditCard annotation={{ ...annotation, format: { font: "Times New Roman", paragraphs: 68 } }} />);
    expect(screen.getByText("Times New Roman")).toHaveAttribute("translate", "no");
    expect(screen.getByText("68 paragraphs")).toBeInTheDocument();
});
