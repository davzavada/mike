"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { FolderOpen, FolderPlus, Loader2 } from "lucide-react";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "@/app/components/ui/popover";
import { FileTypeIcon } from "@/app/components/shared/FileTypeIcon";
import { ProjectPickerModal } from "@/app/components/modals/ProjectPickerModal";
import { WarningPopup } from "@/app/components/popups/WarningPopup";
import { useProjectPicker } from "@/app/hooks/useProjectPicker";
import { useChatHistoryContext } from "@/app/contexts/ChatHistoryContext";
import type { Message } from "@/app/components/shared/types";
import { moveChatToProject } from "@/app/lib/mikeApi";
import { can, roleFrom } from "@/app/lib/permissions";
import { notifyError } from "@/app/lib/userFacingError";
import { LIQUID_GLASS_HOVER_CLASS } from "@/app/components/ui/liquid-surface";
import { cn } from "@/app/lib/utils";
import { displayFilename } from "@mike/client";

export type ChatSource = { key: string; filename: string };

/** The documents attached anywhere in a chat, once each, in first-use order. */
export function chatSources(messages: Message[]): ChatSource[] {
    const seen = new Set<string>();
    const sources: ChatSource[] = [];
    for (const message of messages) {
        for (const file of message.files ?? []) {
            const key = file.document_id ?? file.filename;
            if (seen.has(key)) continue;
            seen.add(key);
            sources.push({ key, filename: file.filename });
        }
    }
    return sources;
}

function extensionOf(filename: string) {
    const dot = filename.lastIndexOf(".");
    return dot > 0 ? filename.slice(dot + 1).toLowerCase() : null;
}

/**
 * The chat's context, in the header: a tinted button counting the documents
 * the chat works with, opening the project and sources behind it. A chat on
 * its own can be added to a project from here, which turns on the project
 * agent: the project's files, memory and members become its context.
 */
export function ChatContextButton({
    chatId,
    messages,
    canMove,
}: {
    chatId: string;
    messages: Message[];
    /** Whether the caller may move this chat (they started it). */
    canMove: boolean;
}) {
    const router = useRouter();
    const { loadChats } = useChatHistoryContext();
    const picker = useProjectPicker();
    const [open, setOpen] = useState(false);
    const [moving, setMoving] = useState(false);
    const sources = useMemo(() => chatSources(messages), [messages]);
    const writableProjects = useMemo(
        () =>
            (picker.projects ?? []).filter((project) =>
                can(roleFrom(project), "content.edit"),
            ),
        [picker.projects],
    );

    const addToProject = async () => {
        const projectId = picker.selectedId;
        if (!projectId) return;
        setMoving(true);
        try {
            await moveChatToProject(chatId, projectId);
            picker.closePicker();
            void loadChats();
            router.push(`/projects/${projectId}/assistant/chat/${chatId}`);
        } catch (error) {
            notifyError(error, { action: "add the chat to the project" });
        } finally {
            setMoving(false);
        }
    };

    return (
        <>
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <button
                        type="button"
                        aria-label={
                            sources.length === 1
                                ? "Chat context: 1 source"
                                : `Chat context: ${sources.length} sources`
                        }
                        title="Project and sources"
                        className="flex h-8 items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 text-sm font-medium text-blue-700 shadow-xs transition-colors hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
                    >
                        <FolderOpen aria-hidden="true" className="h-4 w-4" />
                        <span>{sources.length}</span>
                    </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 p-1.5">
                    <p className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">
                        Project
                    </p>
                    {canMove ? (
                        <button
                            type="button"
                            onClick={() => {
                                setOpen(false);
                                picker.openPicker();
                            }}
                            className={cn(
                                "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-foreground",
                                LIQUID_GLASS_HOVER_CLASS,
                            )}
                        >
                            <FolderPlus
                                aria-hidden="true"
                                className="h-4 w-4 shrink-0 text-muted-foreground"
                            />
                            <span>Add to project</span>
                        </button>
                    ) : (
                        <p className="px-2 py-1.5 text-sm text-muted-foreground">
                            Not in a project.
                        </p>
                    )}
                    <div className="my-1.5 border-t border-border" />
                    <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
                        Sources
                    </p>
                    {sources.length === 0 ? (
                        <p className="px-2 pb-1.5 text-sm text-muted-foreground">
                            No documents attached yet.
                        </p>
                    ) : (
                        <ul className="max-h-64 overflow-y-auto">
                            {sources.map((source) => (
                                <li
                                    key={source.key}
                                    className="flex min-h-8 items-center gap-2 px-2 py-1 text-sm text-foreground"
                                >
                                    <FileTypeIcon
                                        fileType={extensionOf(source.filename)}
                                        className="h-3.5 w-3.5 shrink-0"
                                    />
                                    <span className="min-w-0 break-words">
                                        {displayFilename(source.filename)}
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </PopoverContent>
            </Popover>
            <ProjectPickerModal
                open={picker.open}
                onClose={picker.closePicker}
                projects={writableProjects}
                loading={picker.loading}
                selectedId={picker.selectedId}
                onSelect={picker.setSelectedId}
                breadcrumbs={["Assistant", "Add to project"]}
                primaryAction={{
                    label: moving ? (
                        <Loader2 aria-label="Adding" className="h-4 w-4 animate-spin" />
                    ) : (
                        "Add to project"
                    ),
                    type: "button",
                    onClick: () => void addToProject(),
                    disabled: !picker.selectedId || moving,
                }}
            />
            <WarningPopup
                open={!!picker.error}
                onClose={picker.clearError}
                title="Projects could not be loaded"
                message={picker.error ?? ""}
            />
        </>
    );
}
