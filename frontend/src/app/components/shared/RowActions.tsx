"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
    Check,
    Download,
    Eye,
    EyeOff,
    Eraser,
    FilePen,
    FilePlus2,
    FileText as WordIcon,
    FolderMinus,
    Hash,
    History,
    Loader2,
    Lock,
    LockOpen,
    MessageSquare,
    Pencil,
    Plus,
    Signature,
    SquarePen,
    Table2,
    Trash2,
    Upload,
    X,
} from "lucide-react";
import { SubfolderSvgIcon } from "@/app/components/shared/FolderSvgIcon";
import {
    CLOSE_ROW_ACTIONS_EVENT,
    closeRowActionMenus,
} from "@/app/components/shared/TablePrimitive";
import {
    Dropdown,
    DropdownContent,
    DropdownItem,
    DropdownSeparator,
    DropdownTrigger,
} from "@mike/ui";
import { notifyError } from "@/app/lib/userFacingError";
import { LIQUID_GLASS_HOVER_CLASS } from "@/app/components/ui/liquid-surface";

export { CLOSE_ROW_ACTIONS_EVENT, closeRowActionMenus };

export type RowAddStatus = "idle" | "pending" | "complete";

interface Props {
    /** Opens the project's agent with this row attached to the message. */
    onAddToAgent?: () => void;
    /** Starts a tabular review with this row preselected. */
    onAddToReview?: () => void;
    addToAgentLabel?: string;
    addToReviewLabel?: string;
    onDeselect?: () => void;
    onView?: () => void;
    /** Opens the row's Word document with editing on. */
    onEdit?: () => void;
    /** The same, but what is saved becomes a new version. */
    onEditAsNewVersion?: () => void;
    /** Copies the row into the caller's own collection; `addLabel` names it. */
    onAdd?: () => void;
    addLabel?: string;
    /** Keep the menu open to display progress and completion of an add action. */
    addStatus?: RowAddStatus;
    addDisabled?: boolean;
    onDelete?: () => void | Promise<void>;
    onHide?: () => void;
    onUnhide?: () => void;
    onDownload?: () => void;
    /** Opens the Sign dialog for the row's document. */
    onSign?: () => void;
    onClearResults?: () => void;
    clearResultsDisabled?: boolean;
    onRemoveFromFolder?: () => void;
    onShowAllVersions?: () => void;
    onUploadNewVersion?: () => void;
    /** Opens the row's document in desktop Word, by what a save there does. */
    onOpenInWord?: (mode: "same_version" | "new_version") => void;
    /**
     * Desktop Word holds the row's document: whatever would change it is
     * disabled, as in a locked row. Renaming is not a change to the file.
     */
    reserved?: boolean;
    /** Frees a reserved document. */
    onCancelReservation?: () => void;
    /**
     * Locks the row's document against changes, or unlocks it when `locked`.
     * A locked row still offers Edit, Upload new version, Rename and Delete,
     * disabled: the menu keeps its shape and shows what the lock holds back.
     */
    onToggleLock?: () => void;
    locked?: boolean;
    onNewSubfolder?: () => void;
    /**
     * Offered but refused: the caller's role cannot organize folders here.
     * Shown disabled rather than hidden, so the menu is the same shape for
     * everybody and the reason is legible — the same treatment Delete has.
     */
    newSubfolderDisabled?: boolean;
    deleting?: boolean;
    deleteDisabled?: boolean;
    onEditDetails?: () => void;
    onRename?: () => void;
    onUpdateCmNumber?: () => void;
    viewLabel?: string;
    editDetailsLabel?: string;
    newSubfolderLabel?: string;
    renameLabel?: string;
    uploadNewVersionLabel?: string;
    deleteLabel?: string;
}
type RowActionMenuItemsProps = Props & {
    /** Called when an action is chosen. The menu closes on its own. */
    onClose?: () => void;
};

/**
 * The actions of a row menu, as dropdown items. Render them inside a
 * `DropdownContent`: `RowActions` does for the row's button, and
 * `DropdownAtPoint` does for a right-click menu.
 */
export function RowActionMenuItems({
    onAddToAgent,
    onAddToReview,
    addToAgentLabel = "Add to Agent",
    addToReviewLabel = "Add to Tabular Review",
    onDeselect,
    onView,
    onEdit,
    onEditAsNewVersion,
    onAdd,
    addLabel = "Add",
    addStatus,
    addDisabled = false,
    onDelete,
    onHide,
    onUnhide,
    onDownload,
    onSign,
    onClearResults,
    clearResultsDisabled,
    onRemoveFromFolder,
    onShowAllVersions,
    onUploadNewVersion,
    onOpenInWord,
    reserved = false,
    onCancelReservation,
    onToggleLock,
    locked = false,
    onNewSubfolder,
    newSubfolderDisabled = false,
    deleting,
    deleteDisabled = false,
    onEditDetails,
    onRename,
    onUpdateCmNumber,
    viewLabel = "View",
    editDetailsLabel = "Edit details",
    newSubfolderLabel = "New subfolder",
    renameLabel = "Rename",
    uploadNewVersionLabel = "Upload new version",
    deleteLabel = "Delete",
    onClose,
}: RowActionMenuItemsProps) {
    const run = (action: () => void) => () => {
        onClose?.();
        action();
    };

    // "Delete" alone would make the title "Couldn't delete"; callers that
    // name the row ("Delete review") already read as an action.
    const deleteAction =
        deleteLabel.trim().toLowerCase() === "delete"
            ? "delete this item"
            : deleteLabel.trim().toLowerCase();

    async function runDelete() {
        if (!onDelete) return;
        try {
            await onDelete();
        } catch (error) {
            notifyError(error, {
                action: deleteAction,
                onRetry: () => void runDelete(),
            });
        }
    }

    const editItem = onEdit && (
        <DropdownItem disabled={locked || reserved} onSelect={run(onEdit)}>
            <SquarePen className="h-3.5 w-3.5" />
            Edit
        </DropdownItem>
    );
    // A Word document can be edited in several ways, kept together.
    const inOwnSection = !!(onEditAsNewVersion || onOpenInWord);

    return (
        <>
            {onAddToAgent && (
                <DropdownItem onSelect={run(onAddToAgent)}>
                    <MessageSquare className="h-3.5 w-3.5" />
                    {addToAgentLabel}
                </DropdownItem>
            )}
            {onAddToReview && (
                <DropdownItem onSelect={run(onAddToReview)}>
                    <Table2 className="h-3.5 w-3.5" />
                    {addToReviewLabel}
                </DropdownItem>
            )}
            {(onAddToAgent || onAddToReview) && <DropdownSeparator />}
            {inOwnSection && (
                <>
                    {editItem}
                    {onEditAsNewVersion && (
                        <DropdownItem
                            disabled={locked || reserved}
                            onSelect={run(onEditAsNewVersion)}
                        >
                            <FilePen className="h-3.5 w-3.5" />
                            Edit in a new version
                        </DropdownItem>
                    )}
                    {onOpenInWord && (
                        <>
                            <DropdownItem
                                onSelect={run(() => onOpenInWord("same_version"))}
                            >
                                <WordIcon className="h-3.5 w-3.5" />
                                Open in Word
                            </DropdownItem>
                            <DropdownItem
                                disabled={locked}
                                onSelect={run(() => onOpenInWord("new_version"))}
                            >
                                <FilePlus2 className="h-3.5 w-3.5" />
                                Open in Word as a new version
                            </DropdownItem>
                        </>
                    )}
                    {reserved && onCancelReservation && (
                        <DropdownItem onSelect={run(onCancelReservation)}>
                            <LockOpen className="h-3.5 w-3.5" />
                            Cancel reservation
                        </DropdownItem>
                    )}
                    <DropdownSeparator />
                </>
            )}
            {onDeselect && (
                <DropdownItem onSelect={run(onDeselect)}>
                    <X className="h-3.5 w-3.5" />
                    Deselect rows
                </DropdownItem>
            )}
            {onView && (
                <DropdownItem onSelect={run(onView)}>
                    <Eye className="h-3.5 w-3.5" />
                    {viewLabel}
                </DropdownItem>
            )}
            {!inOwnSection && editItem}
            {onUploadNewVersion && (
                <DropdownItem
                    disabled={locked || reserved}
                    onSelect={run(onUploadNewVersion)}
                >
                    <Upload className="h-3.5 w-3.5" />
                    {uploadNewVersionLabel}
                </DropdownItem>
            )}
            {onAdd && (
                <DropdownItem
                    disabled={addDisabled || addStatus === "pending" || addStatus === "complete"}
                    aria-busy={addStatus === "pending" || undefined}
                    className={addStatus === "complete" ? "data-[disabled]:opacity-100" : undefined}
                    onSelect={(event) => {
                        if (addStatus !== undefined) event.preventDefault();
                        else onClose?.();
                        onAdd();
                    }}
                >
                    {addStatus === "pending" ? (
                        <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />
                    ) : addStatus === "complete" ? (
                        <Check aria-hidden="true" className="h-3.5 w-3.5 text-green-600" />
                    ) : (
                        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                    )}
                    <span aria-live={addStatus !== undefined ? "polite" : undefined}>{addLabel}</span>
                </DropdownItem>
            )}
            {onNewSubfolder && (
                // Offered but refused when disabled, so the menu is the same
                // shape for everybody.
                <DropdownItem
                    disabled={newSubfolderDisabled}
                    onSelect={run(onNewSubfolder)}
                >
                    <SubfolderSvgIcon className="h-3.5 w-3.5 shrink-0" />
                    {newSubfolderLabel}
                </DropdownItem>
            )}
            {onRename && (
                <DropdownItem disabled={locked} onSelect={run(onRename)}>
                    <Pencil className="h-3.5 w-3.5" />
                    {renameLabel}
                </DropdownItem>
            )}
            {onEditDetails && (
                <DropdownItem onSelect={run(onEditDetails)}>
                    <Pencil className="h-3.5 w-3.5" />
                    {editDetailsLabel}
                </DropdownItem>
            )}
            {onUpdateCmNumber && (
                <DropdownItem onSelect={run(onUpdateCmNumber)}>
                    <Hash className="h-3.5 w-3.5" />
                    Edit CM No.
                </DropdownItem>
            )}
            {onDownload && (
                <DropdownItem onSelect={run(onDownload)}>
                    <Download className="h-3.5 w-3.5" />
                    Download
                </DropdownItem>
            )}
            {onSign && (
                <DropdownItem onSelect={run(onSign)}>
                    <Signature className="h-3.5 w-3.5" />
                    Sign
                </DropdownItem>
            )}
            {onToggleLock && (
                <DropdownItem
                    disabled={reserved && !locked}
                    onSelect={run(onToggleLock)}
                >
                    {locked ? (
                        <LockOpen className="h-3.5 w-3.5" />
                    ) : (
                        <Lock className="h-3.5 w-3.5" />
                    )}
                    {locked ? "Unlock" : "Lock"}
                </DropdownItem>
            )}
            {onShowAllVersions && (
                <DropdownItem onSelect={run(onShowAllVersions)}>
                    <History className="h-3.5 w-3.5" />
                    Show all versions
                </DropdownItem>
            )}
            {onRemoveFromFolder && (
                <DropdownItem onSelect={run(onRemoveFromFolder)}>
                    <FolderMinus className="h-3.5 w-3.5" />
                    Remove from subfolder
                </DropdownItem>
            )}
            {onClearResults && (
                <DropdownItem disabled={clearResultsDisabled} onSelect={run(onClearResults)}>
                    <Eraser className="h-3.5 w-3.5" />
                    Clear results
                </DropdownItem>
            )}
            {onUnhide && (
                <DropdownItem onSelect={run(onUnhide)}>
                    <Eye className="h-3.5 w-3.5" />
                    Activate
                </DropdownItem>
            )}
            {onHide && (
                <DropdownItem onSelect={run(onHide)}>
                    <EyeOff className="h-3.5 w-3.5" />
                    Deactivate
                </DropdownItem>
            )}
            {onDelete && (
                <DropdownItem
                    variant="destructive"
                    disabled={deleting || deleteDisabled || locked || reserved}
                    onSelect={run(() => { void runDelete(); })}
                >
                    <Trash2 className="h-3.5 w-3.5" />
                    {deleteLabel}
                </DropdownItem>
            )}
        </>
    );
}

/** Width shared by the row button menu and the right-click menu. */
export const ROW_ACTION_MENU_CLASS = "w-60";

function CustomRowActionItems({
    renderItems,
    onActionChosen,
}: {
    renderItems: (onActionChosen: () => void) => ReactNode;
    onActionChosen: () => void;
}) {
    return renderItems(onActionChosen);
}

export function RowActions({
    renderItems,
    ariaLabel = "Open row actions",
    ...props
}: Props & {
    /** Reuse these items in selection and right-click menus as well. */
    renderItems?: (onActionChosen: () => void) => ReactNode;
    ariaLabel?: string;
}) {
    const [open, setOpen] = useState(false);
    // An action often opens something that takes focus itself (an inline
    // rename field, a modal). Returning focus to the button afterwards would
    // blur it, so focus only returns when the menu is dismissed unused.
    const actionChosenRef = useRef(false);

    // Lets a table close an open row menu when its rows change underneath it.
    useEffect(() => {
        if (!open) return;
        function handleCloseRowActions() {
            setOpen(false);
        }
        document.addEventListener(CLOSE_ROW_ACTIONS_EVENT, handleCloseRowActions);
        return () =>
            document.removeEventListener(
                CLOSE_ROW_ACTIONS_EVENT,
                handleCloseRowActions,
            );
    }, [open]);

    return (
        <Dropdown open={open} onOpenChange={setOpen}>
            <DropdownTrigger asChild>
                <button
                    type="button"
                    aria-label={ariaLabel}
                    // The row itself is clickable; opening its menu must not
                    // also activate the row.
                    onClick={(event) => event.stopPropagation()}
                    className={`flex h-6 w-6 items-center justify-center rounded leading-none text-gray-700 transition-colors hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 ${LIQUID_GLASS_HOVER_CLASS}`}
                >
                    <span aria-hidden className="text-xs tracking-widest">···</span>
                </button>
            </DropdownTrigger>
            <DropdownContent
                align="end"
                className={ROW_ACTION_MENU_CLASS}
                // React events bubble through the portal to the row.
                onClick={(event) => event.stopPropagation()}
                onCloseAutoFocus={(event) => {
                    if (actionChosenRef.current) event.preventDefault();
                    actionChosenRef.current = false;
                }}
            >
                {renderItems ? (
                    <CustomRowActionItems
                        renderItems={renderItems}
                        onActionChosen={() => {
                            actionChosenRef.current = true;
                        }}
                    />
                ) : (
                    <RowActionMenuItems
                        {...props}
                        onClose={() => {
                            actionChosenRef.current = true;
                        }}
                    />
                )}
            </DropdownContent>
        </Dropdown>
    );
}
