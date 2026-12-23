"use client";
// Render reads the mutable editor facade (snapshot, review items); React
// Compiler would cache those reads per editor instance and go stale.
"use no memo";

import {
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import type {
    Editor,
    ReviewCommentPlacement,
} from "@docx-editor.dev/core/contracts/editor";
import {
    ReviewRailContext,
    useEditorSnapshot,
    useEditorState,
} from "@docx-editor.dev/react";
import { MessageSquareText, X } from "lucide-react";
import { PillButtonUI, TextButtonUI } from "@mike/ui";
import { DocxCommentComposer } from "./DocxCommentComposer";
import { groupCommentThreads } from "./commentThreads";
import { DocxReviewActions } from "./DocxReviewActions";
import { DocxCommentCard } from "./DocxCommentCard";
import { openReviewPane, useRequestedReviewPane } from "./docxReviewPane";

/** A narrower viewer keeps its width for the page until Comments is pressed. */
const PREVIEW_COLUMN_MIN_WIDTH = 720;

/** Host-owned comment column, docked beside the editor viewport like its navigation pane. */
export function DocxReviewPanel({
    editor,
    author,
    toolbar = null,
    surface = null,
    rail = null,
    preview = false,
    onReveal,
}: {
    editor: Editor | null;
    author?: string;
    toolbar?: HTMLElement | null;
    surface?: HTMLElement | null;
    /** Flex row holding the viewport; the column is appended after it. */
    rail?: HTMLElement | null;
    /**
     * Only shown for reading: clicking a change or a comment offers nothing.
     * Without the toolbar's Comments button, comments open by themselves.
     */
    preview?: boolean;
    /** The reader chose a comment in the column; its place is on view. */
    onReveal?: () => void;
}) {
    const [column, setColumn] = useState<HTMLElement | null>(null);
    useEditorSnapshot(editor);
    // Toggling the pane is a state tick, not a document or selection change,
    // so useEditorSnapshot alone never re-renders for the Comments button.
    useEditorState((snapshot) => snapshot.reviewPaneOpen);
    const [replyKey, setReplyKey] = useState<string | null>(null);
    const [editKey, setEditKey] = useState<string | null>(null);
    // A fresh object per request so viewing the same comment twice re-reveals it.
    const [viewRequest, setViewRequest] = useState<{ key: string } | null>(
        null,
    );
    const registry = useContext(ReviewRailContext);
    const register = useRef(registry?.register);
    const open = useRequestedReviewPane(editor);
    // Registration tells the native viewport to reserve room beside the page.
    // Capture the registration function once: the registry value changes its
    // identity when its mounted count changes.
    useEffect(() => (open ? register.current?.() : undefined), [open]);
    const items = (editor?.getReviewItems() ?? []).filter(
        (item): item is ReviewCommentPlacement => item.kind === "comment",
    );
    const hasComments = items.length > 0;
    // Once per document, so closing the column keeps it closed.
    const shownFor = useRef<Editor | null>(null);
    useEffect(() => {
        if (!editor || !preview || !rail || !hasComments) return;
        if (shownFor.current === editor) return;
        shownFor.current = editor;
        if (rail.clientWidth >= PREVIEW_COLUMN_MIN_WIDTH) openReviewPane(editor);
    }, [editor, preview, rail, hasComments]);
    if (!editor) return null;
    // Replies and edits are written in the thread's bubble.
    const inBubble = (start: () => void) => {
        openReviewPane(editor);
        start();
    };
    const startReply = (key: string) => {
        setEditKey(null);
        setReplyKey(key);
    };
    const startEdit = (key: string) => {
        setReplyKey(null);
        setEditKey(key);
    };
    return (
        <>
            <DocxCommentComposer
                editor={editor}
                author={author}
                toolbar={toolbar}
                surface={surface}
            />
            {surface && !preview && (
                <DocxReviewActions
                    editor={editor}
                    surface={surface}
                    panel={column}
                    author={author}
                    onReply={(key) => inBubble(() => startReply(key))}
                    onEdit={(key) => inBubble(() => startEdit(key))}
                    onView={(key) => inBubble(() => setViewRequest({ key }))}
                />
            )}
            {preview &&
                hasComments &&
                !open &&
                rail &&
                createPortal(
                    <PillButtonUI
                        tone="white"
                        size="xs"
                        data-translate
                        className="absolute top-3 right-5 z-10"
                        onClick={() => openReviewPane(editor)}
                    >
                        <MessageSquareText
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0"
                        />
                        Comments
                    </PillButtonUI>,
                    rail,
                )}
            {open &&
                rail &&
                createPortal(
                    <CommentColumn
                        ref={setColumn}
                        editor={editor}
                        items={items}
                        author={author}
                        readOnly={preview}
                        onReveal={onReveal}
                        replyKey={replyKey}
                        editKey={editKey}
                        viewRequest={viewRequest}
                        onReply={startReply}
                        onReplyClose={() => setReplyKey(null)}
                        onEdit={startEdit}
                        onEditClose={() => setEditKey(null)}
                    />,
                    rail,
                )}
        </>
    );
}

function CommentColumn({
    ref,
    editor,
    items,
    author,
    readOnly,
    onReveal,
    replyKey,
    editKey,
    viewRequest,
    onReply,
    onReplyClose,
    onEdit,
    onEditClose,
}: {
    ref: (element: HTMLElement | null) => void;
    editor: Editor;
    items: readonly ReviewCommentPlacement[];
    author?: string;
    readOnly: boolean;
    onReveal?: () => void;
    replyKey: string | null;
    editKey: string | null;
    viewRequest: { key: string } | null;
    onReply: (key: string) => void;
    onReplyClose: () => void;
    onEdit: (key: string) => void;
    onEditClose: () => void;
}) {
    const list = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const original = editor.snapshot().zoomMode;
        if (original?.type !== "fit") return;
        // Keep the page usable beside the column in a narrow panel; let the
        // page scroll horizontally once there is too little room for both.
        const withCards = {
            ...original,
            minZoom: Math.min(
                original.maxZoom ?? 1,
                Math.max(original.minZoom ?? 0.1, 0.4),
            ),
        };
        editor.setZoomMode(withCards);
        return () => {
            // Preserve a manual zoom chosen while the column was visible.
            if (
                JSON.stringify(editor.snapshot().zoomMode) ===
                JSON.stringify(withCards)
            )
                editor.setZoomMode(original);
        };
    }, [editor]);
    // Replies stay in their parent thread, not separate bubbles.
    const { threads, replies, activeThread } = groupCommentThreads(items);
    useEffect(() => {
        // Follow selection in the document without moving the page itself.
        if (!activeThread) return;
        list.current
            ?.querySelector<HTMLElement>(
                `:scope > [data-comment-key="${CSS.escape(activeThread)}"]`,
            )
            ?.scrollIntoView?.({ block: "nearest" });
    }, [activeThread]);
    useEffect(() => {
        // "View comment" from a highlight: reveal and focus its bubble.
        if (!viewRequest) return;
        // Opening the pane relayouts the page and the engine then refocuses
        // its surface; reveal the bubble once that has settled.
        let frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {
                const bubble = list.current?.querySelector<HTMLElement>(
                    `[data-comment-key="${CSS.escape(viewRequest.key)}"]`,
                );
                bubble?.scrollIntoView?.({ block: "nearest" });
                bubble?.focus({ preventScroll: true });
            });
        });
        return () => cancelAnimationFrame(frame);
    }, [viewRequest]);
    return (
        <aside
            ref={ref}
            aria-label="Document comments"
            data-translate
            className="flex min-h-0 w-[calc(var(--mike-docx-comment-width)+24px)] flex-none flex-col text-xs text-foreground"
            onKeyDown={(event) => {
                event.stopPropagation();
                // Escape in a portaled card menu closes only that menu.
                if (
                    event.key === "Escape" &&
                    event.currentTarget.contains(event.target as Node)
                )
                    editor.exec({ type: "toggleReviewPane" });
            }}
        >
            <div className="flex flex-none items-center justify-between py-3 pr-2 pl-3">
                <h2 className="text-sm font-medium">Comments</h2>
                <TextButtonUI
                    size="icon-xs"
                    aria-label="Close comments"
                    title="Close comments"
                    onClick={() => editor.exec({ type: "toggleReviewPane" })}
                >
                    <X aria-hidden="true" className="h-4 w-4" />
                </TextButtonUI>
            </div>
            <div
                ref={list}
                className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3"
            >
                {items.length === 0 && (
                    <p className="py-3 text-muted-foreground">No comments.</p>
                )}
                {threads.map((item) => (
                    <DocxCommentCard
                        key={item.key}
                        editor={editor}
                        thread={item}
                        replies={replies.get(item.key) ?? []}
                        items={items}
                        author={author}
                        readOnly={readOnly}
                        onReveal={onReveal}
                        replyKey={replyKey}
                        editKey={editKey}
                        onReply={onReply}
                        onReplyClose={onReplyClose}
                        onEdit={onEdit}
                        onEditClose={onEditClose}
                    />
                ))}
            </div>
        </aside>
    );
}
