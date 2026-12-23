"use client";

import { Cloud, FolderUp, HardDrive, Mail, Upload } from "lucide-react";
import {
    Dropdown,
    DropdownContent,
    DropdownItem,
    DropdownTrigger,
    HeaderButtonUI,
    TabPillButtonUI,
} from "@mike/ui";

interface DocumentUploadMenuProps {
    onSavedFiles?: (() => void) | null;
    onUploadFiles: (() => void) | null;
    onUploadFolder?: (() => void) | null;
    /** Import messages from the user's Gmail; omitted where it is not offered. */
    onGmailImport?: (() => void) | null;
    /** Import files picked from the user's Google Drive; omitted where it is not offered. */
    onDriveImport?: (() => void) | null;
    disabled?: boolean;
    toolbar?: boolean;
    /** The toolbar button's text. */
    label?: string;
    /**
     * Legora's full-width black "Upload files" button, at the foot of a
     * file panel; its menu opens upwards.
     */
    primary?: boolean;
}

export function DocumentUploadMenu({
    onSavedFiles,
    onUploadFiles,
    onUploadFolder,
    onGmailImport,
    onDriveImport,
    disabled = false,
    toolbar = false,
    label = "Upload",
    primary = false,
}: DocumentUploadMenuProps) {
    const TriggerButton = toolbar ? TabPillButtonUI : HeaderButtonUI;
    const triggerDisabled =
        disabled || (!onSavedFiles && !onUploadFiles && !onUploadFolder);

    return (
        <Dropdown>
            <DropdownTrigger asChild>
                {primary ? (
                    <button
                        type="button"
                        disabled={triggerDisabled}
                        className="flex h-8 w-full items-center justify-center gap-2 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50"
                    >
                        Upload files
                    </button>
                ) : (
                    <TriggerButton
                        disabled={triggerDisabled}
                        title={label}
                        aria-label={label}
                        {...(toolbar ? { className: "pl-2" } : { iconOnly: true })}
                    >
                        <Upload aria-hidden="true" className="h-3.5 w-3.5" />
                        {toolbar && label}
                    </TriggerButton>
                )}
            </DropdownTrigger>
            <DropdownContent
                align={primary ? "center" : "end"}
                side={primary ? "top" : undefined}
                className={primary ? "w-[var(--radix-dropdown-menu-trigger-width)] p-1" : "min-w-40 p-1"}
            >
                {onSavedFiles !== undefined && (
                    <DropdownItem
                        disabled={disabled || !onSavedFiles}
                        onSelect={() => onSavedFiles?.()}
                        className="flex items-center px-3 py-2"
                    >
                        <Cloud className="mr-2 h-3.5 w-3.5" />
                        Saved Documents
                    </DropdownItem>
                )}
                <DropdownItem
                    disabled={disabled || !onUploadFiles}
                    onSelect={() => onUploadFiles?.()}
                    className="flex items-center px-3 py-2"
                >
                    <Upload className="mr-2 h-3.5 w-3.5" />
                    Upload Documents
                </DropdownItem>
                {onUploadFolder !== undefined && (
                    <DropdownItem
                        disabled={disabled || !onUploadFolder}
                        onSelect={() => onUploadFolder?.()}
                        className="flex items-center px-3 py-2"
                    >
                        <FolderUp className="mr-2 h-3.5 w-3.5" />
                        Upload folder
                    </DropdownItem>
                )}
                {onGmailImport !== undefined && (
                    <DropdownItem
                        disabled={disabled || !onGmailImport}
                        onSelect={() => onGmailImport?.()}
                        className="flex items-center px-3 py-2"
                    >
                        <Mail className="mr-2 h-3.5 w-3.5" />
                        Import from Gmail
                    </DropdownItem>
                )}
                {onDriveImport !== undefined && (
                    <DropdownItem
                        disabled={disabled || !onDriveImport}
                        onSelect={() => onDriveImport?.()}
                        className="flex items-center px-3 py-2"
                    >
                        <HardDrive className="mr-2 h-3.5 w-3.5" />
                        Import from Google Drive
                    </DropdownItem>
                )}
            </DropdownContent>
        </Dropdown>
    );
}
