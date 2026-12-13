import { describe, expect, it, vi } from "vitest";
import { ASSISTANT_REVISION_AUTHOR, createLiveDocxEditor } from "./docxLiveEditor";

type Match = { blockId: string; start: number; length: number; text: string; scope?: unknown };

/** An editor holding paragraphs of text, whose replacements become review items. */
function fakeEditor(
    paragraphs: string[],
    options: { editable?: boolean; refuse?: boolean; noReviewModule?: boolean } = {},
) {
    let mode: "editing" | "suggesting" | "viewing" = "editing";
    const reviewItems: { key: string }[] = [];
    const exec = vi.fn((command: { type: string; match?: Match; text?: string; keys?: string[]; author?: string }) => {
        if (command.type === "replaceMatch") {
            if (options.refuse) return { ok: false, code: "refused", reason: "Inside a tracked change." };
            reviewItems.push({ key: `rev-${reviewItems.length + 1}` });
            return { ok: true, changed: true, modeAtReplace: mode };
        }
        return { ok: true, changed: false };
    });
    const editor = {
        exec,
        setEditingMode: vi.fn((next: typeof mode) => {
            if (options.noReviewModule && next === "suggesting") {
                return { ok: false, code: "unsupported", reason: "no review module" };
            }
            mode = next;
            return { ok: true, changed: false };
        }),
        snapshot: () => ({
            editable: options.editable ?? true,
            editingMode: mode,
            selection: { from: { paraId: "p2" }, to: { paraId: "p2" } },
        }),
        getReviewItems: () => reviewItems,
        findMatches: (query: string) =>
            paragraphs.flatMap((text, index) => {
                const found: Match[] = [];
                let at = text.indexOf(query);
                while (at >= 0) {
                    found.push({ blockId: `b${index}`, start: at, length: query.length, text: query });
                    at = text.indexOf(query, at + 1);
                }
                return found;
            }),
        query: vi.fn((query: { type: string }) => {
            if (query.type === "selectedText") return "";
            if (query.type === "paragraphs") return paragraphs.map((text, index) => ({ paraId: `p${index + 1}`, text }));
            return null;
        }),
        mode: () => mode,
    };
    return editor;
}

describe("createLiveDocxEditor", () => {
    it("makes each edit a suggestion attributed to Mike and restores the user's mode", () => {
        const editor = fakeEditor(["Lhůta činí 30 dnů.", "Kupující zaplatí."]);
        const live = createLiveDocxEditor(editor as never);
        expect(live.applyEdits([{ original: "30 dnů", replacement: "45 dnů" }])).toEqual([
            { index: 0, status: "applied" },
        ]);
        expect(editor.exec).toHaveBeenCalledWith(expect.objectContaining({ type: "replaceMatch", text: "45 dnů" }));
        expect(editor.exec).toHaveBeenCalledWith({
            type: "setReviewChangesAuthor",
            keys: ["rev-1"],
            author: ASSISTANT_REVISION_AUTHOR,
        });
        expect(editor.setEditingMode.mock.calls).toEqual([["suggesting"], ["editing"]]);
        expect(editor.mode()).toBe("editing");
    });

    it("reports text it cannot find once, more than once, or may not change", () => {
        const editor = fakeEditor(["Kupující a Kupující"]);
        expect(
            createLiveDocxEditor(editor as never).applyEdits([
                { original: "Prodávající", replacement: "x" },
                { original: "Kupující", replacement: "x" },
            ]),
        ).toEqual([
            { index: 0, status: "not-found" },
            { index: 1, status: "ambiguous", matches: 2 },
        ]);
        expect(
            createLiveDocxEditor(fakeEditor(["Kupující"], { refuse: true }) as never).applyEdits([
                { original: "Kupující", replacement: "x" },
            ]),
        ).toEqual([{ index: 0, status: "refused", error: "Inside a tracked change." }]);
    });

    it("changes nothing in a read-only document", () => {
        const editor = fakeEditor(["a"], { editable: false });
        expect(createLiveDocxEditor(editor as never).applyEdits([{ original: "a", replacement: "b" }])[0].status).toBe("error");
        expect(editor.exec).not.toHaveBeenCalled();
    });

    it("never makes an untracked change when the editor cannot suggest", () => {
        const editor = fakeEditor(["a"], { noReviewModule: true });
        expect(createLiveDocxEditor(editor as never).applyEdits([{ original: "a", replacement: "b" }])).toEqual([
            { index: 0, status: "error", error: "This editor cannot record tracked changes." },
        ]);
        expect(editor.exec).not.toHaveBeenCalled();
    });

    it("reads the text and the paragraph holding the cursor", () => {
        const live = createLiveDocxEditor(fakeEditor(["Článek 1", "Článek 2"]) as never);
        expect(live.readText()).toBe("Článek 1\nČlánek 2");
        expect(live.context()).toEqual({ paragraph: "Článek 2" });
    });
});
