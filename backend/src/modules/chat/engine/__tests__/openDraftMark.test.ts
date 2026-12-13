import { expect, it } from "vitest";
import { buildMessages, OPEN_DRAFT_MARK, OPEN_DRAFT_PROMPT } from "../contextBuilders";

const systemPrompt = (docs: { doc_id: string; filename: string; open_draft?: boolean }[]) =>
    (buildMessages([{ role: "user", content: "zarovnej do bloku" }], docs) as { role: string; content: string }[])[0].content;

it("marks a document with an open draft and says how to keep editing it", () => {
    const prompt = systemPrompt([
        { doc_id: "doc-0", filename: "Smlouva.docx", open_draft: true },
        { doc_id: "doc-1", filename: "Příloha.docx" },
    ]);
    expect(prompt).toMatch(new RegExp(`- doc-0: .*Smlouva\\.docx.* \\${OPEN_DRAFT_MARK}`));
    expect(prompt).not.toMatch(new RegExp(`- doc-1: .*\\${OPEN_DRAFT_MARK}`));
    expect(prompt).toContain(OPEN_DRAFT_PROMPT);
});

it("says nothing about drafts when none is open", () => {
    const prompt = systemPrompt([{ doc_id: "doc-0", filename: "Smlouva.docx" }]);
    expect(prompt).not.toContain(OPEN_DRAFT_MARK);
});
