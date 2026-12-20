"use client";

import { prefetchAssistantChat } from "@/app/lib/assistantTurns";
import { useMemo, type ReactNode } from "react";
import { Maximize2, MessageSquare } from "lucide-react";
import { displayFilename } from "@mike/client";
import type { Chat, Document, Project } from "@/app/components/shared/types";
import { FileTypeIcon } from "@/app/components/shared/FileTypeIcon";
import { formatDate } from "@/app/components/projects/ProjectPageParts";
import { LIQUID_SUBTLE_PANEL_SURFACE_CLASS } from "@/app/components/ui/liquid-surface";
import { cn } from "@/app/lib/utils";
import {
    documentActivity,
    groupChatsByAge,
    recentDocuments,
} from "@/app/lib/projectHome";

const ROW_CLASS =
    "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-gray-100/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function CardHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
    return (
        <div className="flex h-8 items-center justify-between px-2">
            <h2 className="text-[11px] font-medium uppercase tracking-wide text-gray-500">
                {children}
            </h2>
            {action}
        </div>
    );
}

function fileMeta(document: Document): string {
    const parts = [
        document.file_type ? document.file_type.toUpperCase() : null,
        documentActivity(document)
            ? formatDate(new Date(documentActivity(document)).toISOString())
            : null,
        document.owner_display_name ?? null,
    ];
    return parts.filter(Boolean).join(" · ");
}

/**
 * A project's start page: its name, the composer for a new chat, and the
 * files and chats it last worked on. Shown in the project's Files view
 * before a chat is started.
 */
export function ProjectHome({
    project,
    chats,
    chatsLoading,
    composer,
    onOpenDocument,
    onOpenChat,
    onOpenFileList,
    uploadAction,
    actions,
}: {
    project: Project | null;
    chats: readonly Chat[];
    chatsLoading: boolean;
    composer: ReactNode;
    onOpenDocument: (document: Document) => void;
    onOpenChat: (chatId: string) => void;
    onOpenFileList: () => void;
    /** Shown at the foot of the recent files, as Legora's "Upload files". */
    uploadAction?: ReactNode;
    /** Chips under the composer: quick actions and a new review. */
    actions?: ReactNode;
}) {
    const files = useMemo(
        () => recentDocuments(project?.documents ?? []),
        [project?.documents],
    );
    const chatGroups = useMemo(() => groupChatsByAge(chats), [chats]);
    const subtitle = [project?.cm_number, project?.practice]
        .filter(Boolean)
        .join(" · ");

    return (
        <div className="@container min-h-0 flex-1 overflow-y-auto px-4 pb-8 pt-[12vh]">
            <div className="mx-auto flex w-full max-w-4xl flex-col items-center">
                <h1 className="max-w-full text-center text-2xl font-medium tracking-tight text-gray-900 [overflow-wrap:anywhere]">
                    {project?.name ?? (
                        <span className="inline-block h-7 w-56 animate-pulse rounded bg-gray-200" />
                    )}
                </h1>
                {subtitle && (
                    <p className="mt-1 text-center text-xs text-gray-500">{subtitle}</p>
                )}
                <div className="mt-8 w-full max-w-2xl">{composer}</div>
                {actions && (
                    <div className="mt-3 flex w-full max-w-2xl flex-wrap justify-center gap-1.5 empty:hidden">
                        {actions}
                    </div>
                )}

                <div className="mt-12 grid w-full gap-3 @2xl:grid-cols-2">
                    <section
                        aria-label="Recent files"
                        className={cn("flex min-w-0 flex-col p-2", LIQUID_SUBTLE_PANEL_SURFACE_CLASS)}
                    >
                        <CardHeading
                            action={
                                <button
                                    type="button"
                                    onClick={onOpenFileList}
                                    aria-label="Open full file list"
                                    title="Open full file list"
                                    className="rounded p-1 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    <Maximize2 className="h-3 w-3" />
                                </button>
                            }
                        >
                            Recent files
                        </CardHeading>
                        <div className="max-h-80 overflow-y-auto">
                            {!project ? (
                                <RowSkeletons />
                            ) : files.length === 0 ? (
                                <p className="px-2 py-3 text-xs text-gray-400">No files yet</p>
                            ) : (
                                files.map((document) => (
                                    <button
                                        key={document.id}
                                        type="button"
                                        className={ROW_CLASS}
                                        onClick={() => onOpenDocument(document)}
                                    >
                                        <FileTypeIcon
                                            fileType={document.file_type}
                                            className="mt-0.5 h-3.5 w-3.5 shrink-0"
                                        />
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-xs text-gray-900">
                                                {displayFilename(document.filename)}
                                            </span>
                                            <span className="block truncate text-[11px] text-gray-400">
                                                {fileMeta(document)}
                                            </span>
                                        </span>
                                    </button>
                                ))
                            )}
                        </div>
                        {uploadAction && (
                            <div className="mt-auto px-1 pt-2">{uploadAction}</div>
                        )}
                    </section>

                    <section
                        aria-label="Chat history"
                        className={cn("flex min-w-0 flex-col p-2", LIQUID_SUBTLE_PANEL_SURFACE_CLASS)}
                    >
                        <CardHeading>Chat history</CardHeading>
                        <div className="max-h-80 overflow-y-auto">
                            {chatsLoading && chats.length === 0 ? (
                                <RowSkeletons />
                            ) : chatGroups.length === 0 ? (
                                <p className="px-2 py-3 text-xs text-gray-400">No chats yet</p>
                            ) : (
                                chatGroups.map((group) => (
                                    <div key={group.id} className="mb-1">
                                        <h3 className="px-2 pb-0.5 pt-2 text-[11px] text-gray-400">
                                            {group.label}
                                        </h3>
                                        {group.chats.map((chat) => (
                                            <button
                                                key={chat.id}
                                                type="button"
                                                className={ROW_CLASS}
                                                onClick={() => onOpenChat(chat.id)}
                                                onPointerEnter={() => prefetchAssistantChat(chat.id)}
                                                onPointerDown={() => prefetchAssistantChat(chat.id)}
                                            >
                                                <MessageSquare
                                                    aria-hidden="true"
                                                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400"
                                                />
                                                <span className="min-w-0 flex-1 truncate text-xs text-gray-900">
                                                    {chat.title?.trim() || "Untitled chat"}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                ))
                            )}
                        </div>
                    </section>
                </div>
            </div>
        </div>
    );
}

function RowSkeletons() {
    return (
        <div className="space-y-2 px-2 py-2" aria-hidden="true">
            {[0, 1, 2].map((i) => (
                <div key={i} className="h-3 w-3/4 animate-pulse rounded bg-gray-200" />
            ))}
        </div>
    );
}
