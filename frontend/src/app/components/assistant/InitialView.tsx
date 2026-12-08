"use client";

import { greetingName } from "@mike/client";
import { useRef, type RefObject } from "react";
import { SvgAssetIcon } from "@/app/components/ui/svg-asset-icon";
import quickActionsIcon from "../../../../public/icons/features/quick-actions.svg";
import { MoreHorizontal } from "lucide-react";
import { useAuth } from "@/app/contexts/AuthContext";
import { useUserProfile } from "@/app/contexts/UserProfileContext";
import { useWorkspacePreferences } from "@/app/hooks/useWorkspacePreferences";
import { MikeIcon, LIQUID_GLASS_HOVER_CLASS, LIQUID_GLASS_SUBTLE_CLASS } from "@mike/ui";
import { ChatInput, type ChatInputHandle } from "./ChatInput";
import type { Document, Message, QuickAction } from "../shared/types";

interface InitialViewProps {
    onSubmit: (message: Message) => void;
    inputRef?: RefObject<ChatInputHandle | null>;
    onDocumentClick?: (document: Document) => void;
    quickActions: QuickAction[];
    onEditQuickActions: () => void;
}

const ICON_SIZE = 30;

/** Starts a quick action's workflow in the composer, asking for documents first when it needs them. */
export function runQuickAction(
    input: ChatInputHandle | null,
    action: QuickAction,
) {
    const workflow = action.workflow;
    if (action.document_upload) {
        // The template-drafting default should open the picker on the
        // Templates tab, as the pre-database quick action did. Title is
        // the only stable handle the quick-action row exposes today; if
        // the user renames their copy the picker falls back to Files.
        const wantsTemplates =
            workflow.title.trim().toLowerCase() === "draft from template";
        input?.startWorkflowDocumentSelection(
            workflow,
            action.prompt,
            wantsTemplates ? { initialDocumentTab: "templates" } : undefined,
        );
    } else {
        input?.startWorkflow(workflow, action.prompt);
    }
}
export function InitialView({
    onSubmit,
    onDocumentClick,
    inputRef,
    quickActions,
    onEditQuickActions,
}: InitialViewProps) {
    const { user } = useAuth();
    const { profile } = useUserProfile();
    const { quickActionsVisible, governedByOrganization } =
        useWorkspacePreferences();
    // Shown by default in Personal, as before the profile loads. In an
    // organization's workspace only once its setting is known to allow them:
    // until then (or if it could not be read) it may have turned them off.
    const showQuickActions = governedByOrganization
        ? quickActionsVisible === true
        : quickActionsVisible !== false;
    const localInputRef = useRef<ChatInputHandle>(null);
    const chatInputRef = inputRef ?? localInputRef;

    const username =
        greetingName(profile?.displayName, user?.email);
    const visibleQuickActions = quickActions.filter((action) => action.enabled);

    function handleQuickAction(action: QuickAction) {
        runQuickAction(chatInputRef.current, action);
    }

    return (
        <div className="grid h-full w-full grid-rows-[minmax(0,1fr)_auto_minmax(0,1fr)] px-6">
            <div className="flex min-h-0 items-end justify-center pb-6">
                <div className="flex w-full max-w-4xl items-center justify-center gap-3 px-0 xl:px-8">
                    <MikeIcon size={ICON_SIZE} />
                    <h1 className="min-w-0 text-4xl font-serif font-light text-gray-900">
                        Hi, {username}
                    </h1>
                </div>
            </div>

            <div className="w-full max-w-4xl justify-self-center px-0 xl:px-8">
                <ChatInput
                    ref={chatInputRef}
                    onSubmit={onSubmit}
                    onDocumentClick={onDocumentClick}
                    onCancel={() => {}}
                    isLoading={false}
                />
            </div>

            <div className="min-h-0 w-full max-w-4xl justify-self-center px-0 pt-1 xl:px-8">
                <div className="text-center">
                    <p className="text-xs py-2 mb-12 text-gray-500">
                        AI can make mistakes. Answers are not legal advice.
                    </p>
                </div>

                {showQuickActions && (
                    <div className="flex flex-col items-center">
                        <div className="group relative flex h-5 items-center justify-center">
                            <span className="flex items-center gap-1.5 text-xs font-medium text-gray-800">
                                <SvgAssetIcon
                                    src={quickActionsIcon}
                                    width={14}
                                    height={14}
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5 shrink-0"
                                />
                                Quick actions
                            </span>
                            <button
                                type="button"
                                onClick={onEditQuickActions}
                                aria-label="Configure quick actions"
                                className="absolute left-full ml-1.5 flex h-5 w-5 items-center justify-center text-gray-400 opacity-0 transition-all hover:text-gray-700 group-hover:opacity-100 focus:opacity-100"
                            >
                                <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                        </div>
                        <div className="mt-3 flex flex-wrap justify-center gap-2 text-xs">
                            {visibleQuickActions.map((action) => (
                                <button
                                    key={action.id}
                                    type="button"
                                    onClick={() => handleQuickAction(action)}
                                    className={`inline-flex h-8 items-center justify-center rounded-full px-3 font-medium text-gray-600 ${LIQUID_GLASS_SUBTLE_CLASS} ${LIQUID_GLASS_HOVER_CLASS} transition-all hover:text-gray-900 active:scale-[0.98] disabled:cursor-default disabled:opacity-45 disabled:active:scale-100`}
                                >
                                    {action.name?.trim() ||
                                        action.workflow.title}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
