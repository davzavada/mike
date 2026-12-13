import { beforeEach, describe, expect, it, vi } from "vitest";

const post = vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined);
vi.mock("./mikeApi", () => ({ postProjectChatToolResult: (...args: unknown[]) => post(...args) }));

import {
    liveDocumentRequest,
    registerLiveDocxEditor,
    runLiveDocumentToolCall,
    type LiveDocxEditor,
    type LiveEditRequest,
} from "./liveDocxEditors";

function editor(): LiveDocxEditor {
    return {
        applyEdits: vi.fn((edits: LiveEditRequest[]) => edits.map((_, index) => ({ index, status: "applied" as const }))),
        readText: () => "Text",
        context: () => ({ selection: "Vybraný text" }),
    };
}

describe("live document editors", () => {
    beforeEach(() => post.mockClear());

    it("describes an open editor with this tab's session and the user's selection", () => {
        const unregister = registerLiveDocxEditor("doc-1", editor());
        const request = liveDocumentRequest("doc-1");
        expect(request).toMatchObject({ document_id: "doc-1", selection: "Vybraný text" });
        expect(request?.session).toMatch(/^[A-Za-z0-9-]{8,64}$/);
        unregister();
        expect(liveDocumentRequest("doc-1")).toBeUndefined();
    });

    it("runs a call for this tab once and posts the outcome", () => {
        const open = editor();
        const unregister = registerLiveDocxEditor("doc-2", open);
        const session = liveDocumentRequest("doc-2")!.session;
        const frame = {
            type: "client_tool_call",
            tool_call_id: "call-1",
            name: "edit_open_document",
            input: {
                project_id: "p1",
                document_id: "doc-2",
                session,
                edits: [{ original: "a", replacement: "b" }],
            },
        };
        expect(runLiveDocumentToolCall(frame)).toBe(true);
        // A resumed stream replays the frame; the edit must not happen twice.
        expect(runLiveDocumentToolCall(frame)).toBe(false);
        expect(open.applyEdits).toHaveBeenCalledTimes(1);
        expect(post).toHaveBeenCalledWith("p1", "call-1", { edits: [{ index: 0, status: "applied" }] });
        unregister();
    });

    it("leaves another tab's call alone", () => {
        const open = editor();
        const unregister = registerLiveDocxEditor("doc-3", open);
        expect(
            runLiveDocumentToolCall({
                tool_call_id: "call-2",
                name: "read_open_document",
                input: { project_id: "p1", document_id: "doc-3", session: "another-tab-123" },
            }),
        ).toBe(false);
        expect(post).not.toHaveBeenCalled();
        unregister();
    });

    it("answers that the document closed when its editor is gone", () => {
        const unregister = registerLiveDocxEditor("doc-4", editor());
        const session = liveDocumentRequest("doc-4")!.session;
        unregister();
        runLiveDocumentToolCall({
            tool_call_id: "call-3",
            name: "read_open_document",
            input: { project_id: "p1", document_id: "doc-4", session },
        });
        expect(post).toHaveBeenCalledWith("p1", "call-3", {
            error: "The document is no longer open in the editor.",
        });
    });
});
