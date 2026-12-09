"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Paperclip, Search } from "lucide-react";
import { Modal } from "@/app/components/modals/Modal";
import { ModalTextInput } from "@/app/components/modals/ModalTextInput";
import { TABLE_CHECKBOX_CLASS } from "@/app/components/shared/TablePrimitive";
import {
    importGmailMessages,
    listGmailMessagesForImport,
    MikeApiError,
    type GmailMessageSummary,
} from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";

/** The server imports at most this many messages at once. */
const MAX_SELECTED = 20;

type ListState =
    | { kind: "loading" }
    | { kind: "not_connected" }
    | { kind: "failed" }
    | {
          kind: "ready";
          messages: GmailMessageSummary[];
          nextPageToken: string | null;
      };

interface Props {
    open: boolean;
    onClose: () => void;
    projectId: string;
    /** The folder the imported emails are stored in; null for the project root. */
    folderId: string | null;
    /** Called once the server accepted the import, to refresh the documents. */
    onImported: (count: number) => void;
}

function isNotConnected(error: unknown) {
    return error instanceof MikeApiError && error.code === "gmail_not_connected";
}

/**
 * Pick messages from the user's Gmail and store each in the project as an
 * email document, its attachments as documents of their own beside it.
 */
export function GmailImportModal({
    open,
    onClose,
    projectId,
    folderId,
    onImported,
}: Props) {
    const [query, setQuery] = useState("");
    const [submittedQuery, setSubmittedQuery] = useState("");
    const [attempt, setAttempt] = useState(0);
    const [list, setList] = useState<ListState>({ kind: "loading" });
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [loadingMore, setLoadingMore] = useState(false);
    const [importing, setImporting] = useState(false);
    const listRequest = useRef(0);
    const searchId = useId();

    useEffect(() => {
        if (!open) return;
        const request = ++listRequest.current;
        const controller = new AbortController();
        setList({ kind: "loading" });
        listGmailMessagesForImport(projectId, submittedQuery, null, controller.signal)
            .then((page) => {
                if (request !== listRequest.current) return;
                setList({
                    kind: "ready",
                    messages: page.messages,
                    nextPageToken: page.next_page_token,
                });
            })
            .catch((error) => {
                if (request !== listRequest.current || controller.signal.aborted) return;
                setList({ kind: isNotConnected(error) ? "not_connected" : "failed" });
            });
        return () => controller.abort();
    }, [open, projectId, submittedQuery, attempt]);

    useEffect(() => {
        if (!open) {
            setSelected(new Set());
            setImporting(false);
        }
    }, [open]);

    const loadMore = useCallback(async () => {
        if (list.kind !== "ready" || !list.nextPageToken || loadingMore) return;
        const request = listRequest.current;
        setLoadingMore(true);
        try {
            const page = await listGmailMessagesForImport(
                projectId,
                submittedQuery,
                list.nextPageToken,
            );
            if (request !== listRequest.current) return;
            setList((current) =>
                current.kind === "ready"
                    ? {
                          kind: "ready",
                          messages: [
                              ...current.messages,
                              ...page.messages.filter(
                                  (message) =>
                                      !current.messages.some(
                                          (existing) => existing.id === message.id,
                                      ),
                              ),
                          ],
                          nextPageToken: page.next_page_token,
                      }
                    : current,
            );
        } catch (error) {
            notifyError(error, { action: "load more messages" });
        } finally {
            setLoadingMore(false);
        }
    }, [list, loadingMore, projectId, submittedQuery]);

    const toggle = (id: string, checked: boolean) => {
        setSelected((current) => {
            const next = new Set(current);
            if (checked) next.add(id);
            else next.delete(id);
            return next;
        });
    };

    const runImport = async () => {
        if (selected.size === 0 || importing) return;
        setImporting(true);
        try {
            const result = await importGmailMessages(projectId, folderId, [
                ...selected,
            ]);
            onImported(result.files.length);
            onClose();
        } catch (error) {
            if (isNotConnected(error)) setList({ kind: "not_connected" });
            else notifyError(error, { action: "import the messages" });
        } finally {
            setImporting(false);
        }
    };

    const full = selected.size >= MAX_SELECTED;

    return (
        <Modal
            open={open}
            onClose={onClose}
            breadcrumbs={["Import from Gmail"]}
            footerStatus={
                selected.size > 0 ? (
                    <span className="text-xs text-gray-600">
                        {`${selected.size} selected`}
                    </span>
                ) : undefined
            }
            cancelAction={{ label: "Cancel", onClick: onClose, disabled: importing }}
            primaryAction={{
                label: importing ? "Importing..." : "Import",
                onClick: () => void runImport(),
                disabled: selected.size === 0 || importing,
            }}
        >
            <div className="flex h-full min-h-0 flex-col gap-3">
                <form
                    role="search"
                    onSubmit={(event) => {
                        event.preventDefault();
                        setSelected(new Set());
                        setSubmittedQuery(query.trim());
                    }}
                    className="flex shrink-0 items-center gap-2"
                >
                    <label htmlFor={searchId} className="sr-only">
                        Search Gmail
                    </label>
                    <ModalTextInput
                        id={searchId}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Search Gmail, e.g. from:court has:attachment"
                    />
                    <button
                        type="submit"
                        aria-label="Search"
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-gray-600 hover:bg-gray-100 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                        <Search className="h-4 w-4" />
                    </button>
                </form>

                <div className="min-h-0 flex-1 overflow-y-auto">
                    {list.kind === "loading" ? (
                        <ul aria-hidden="true" className="space-y-2">
                            {[0, 1, 2, 3].map((index) => (
                                <li key={index} className="flex gap-3 px-1 py-2">
                                    <span className="mt-0.5 h-4 w-4 shrink-0 animate-pulse rounded bg-gray-200" />
                                    <span className="flex-1 space-y-1.5">
                                        <span className="block h-3 w-3/5 animate-pulse rounded bg-gray-200" />
                                        <span className="block h-2.5 w-2/5 animate-pulse rounded bg-gray-200" />
                                    </span>
                                </li>
                            ))}
                        </ul>
                    ) : list.kind === "not_connected" ? (
                        <div className="space-y-2 px-1 py-6 text-sm text-gray-700">
                            <p>
                                Gmail is not connected in this workspace. Connect it to
                                import email into this project.
                            </p>
                            <Link
                                href="/settings/connectors"
                                className="font-medium text-gray-900 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                            >
                                Open Connectors
                            </Link>
                        </div>
                    ) : list.kind === "failed" ? (
                        <p className="flex flex-wrap items-center gap-x-2 px-1 py-6 text-sm text-gray-600">
                            <span role="alert">Could not load your messages.</span>
                            <button
                                type="button"
                                onClick={() => setAttempt((value) => value + 1)}
                                className="font-medium text-gray-800 hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                            >
                                Retry
                            </button>
                        </p>
                    ) : list.messages.length === 0 ? (
                        <p className="px-1 py-6 text-sm text-gray-600">
                            No messages match this search.
                        </p>
                    ) : (
                        <ul className="space-y-0.5">
                            {list.messages.map((message) => {
                                const checked = selected.has(message.id);
                                const inputId = `${searchId}-${message.id}`;
                                return (
                                    <li key={message.id}>
                                        <label
                                            htmlFor={inputId}
                                            className="flex cursor-pointer gap-3 rounded-lg px-1 py-2 hover:bg-gray-50"
                                        >
                                            <input
                                                id={inputId}
                                                type="checkbox"
                                                className={`${TABLE_CHECKBOX_CLASS} mt-0.5 shrink-0`}
                                                checked={checked}
                                                disabled={!checked && full}
                                                onChange={(event) =>
                                                    toggle(message.id, event.target.checked)
                                                }
                                            />
                                            <span className="min-w-0 flex-1">
                                                <span className="flex items-start gap-1.5">
                                                    <span className="min-w-0 flex-1 break-words text-sm font-medium text-gray-900">
                                                        {message.subject || "(no subject)"}
                                                    </span>
                                                    {message.hasAttachments && (
                                                        <Paperclip
                                                            aria-label="Has attachments"
                                                            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-500"
                                                        />
                                                    )}
                                                </span>
                                                <span className="block break-words text-xs text-gray-600">
                                                    {message.from}
                                                </span>
                                                <span className="block text-xs text-gray-500">
                                                    {message.date}
                                                </span>
                                                {message.snippet && (
                                                    <span className="mt-0.5 line-clamp-2 block text-xs text-gray-500">
                                                        {message.snippet}
                                                    </span>
                                                )}
                                            </span>
                                        </label>
                                    </li>
                                );
                            })}
                            {list.nextPageToken && (
                                <li>
                                    <button
                                        type="button"
                                        onClick={() => void loadMore()}
                                        disabled={loadingMore}
                                        className="w-full rounded-lg px-1 py-2 text-left text-xs font-medium text-gray-600 hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:cursor-default"
                                    >
                                        {loadingMore ? "Loading..." : "Load more"}
                                    </button>
                                </li>
                            )}
                        </ul>
                    )}
                </div>
                {full && (
                    <p className="shrink-0 text-xs text-gray-600">
                        At most 20 messages can be imported at once.
                    </p>
                )}
            </div>
        </Modal>
    );
}
