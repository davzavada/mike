"use client";
// Render reads the mutable editor facade (review items, mode); React
// Compiler would cache those reads per editor instance and go stale.
"use no memo";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, CheckCheck, Ellipsis, ListTree, ListX } from "lucide-react";
import type { Editor } from "@docx-editor.dev/core/contracts/editor";
import { useEditorSnapshot } from "@docx-editor.dev/react";
import {
    TextButtonUI,
    Dropdown,
    DropdownButton,
    DropdownCheckboxItem,
    DropdownContent,
    DropdownItem,
    DropdownSeparator,
    DropdownTrigger,
} from "@mike/ui";
import { WarningPopup } from "@/app/components/popups/WarningPopup";
import {
    docxCanResolveChanges,
    docxHasTrackedChanges,
    resolveAllDocxChanges,
    type ResolveAllAction,
} from "./docxResolveAll";

const RESOLVE_ALL = [
    { action: "accept", label: "Accept all changes", Icon: CheckCheck },
    { action: "reject", label: "Reject all changes", Icon: ListX },
] as const;

/**
 * Extend EigenPal's overflow panel; keep navigation available when nothing
 * overflows. With an editor, the menu also accepts or rejects every tracked
 * change at once.
 */
export function DocxNavigationMenu({ toolbar, open, onToggle, editor = null }: {
    toolbar: HTMLElement;
    open: boolean;
    onToggle: () => void;
    editor?: Editor | null;
}) {
    useEditorSnapshot(editor);
    const [problem, setProblem] = useState<string | null>(null);
    // Offered only while there is something to decide and the mode allows it.
    const canResolveAll =
        !!editor && docxCanResolveChanges(editor) && docxHasTrackedChanges(editor);
    const resolveAll = (action: ResolveAllAction) => {
        if (!editor) return;
        setProblem(resolveAllDocxChanges(editor, action));
    };
    const warning = (
        <WarningPopup
            open={!!problem}
            title="Unable to update document"
            message={problem}
            onClose={() => setProblem(null)}
        />
    );
    const [menu, setMenu] = useState<{ trigger: HTMLButtonElement | null; panel: HTMLElement | null }>({ trigger: null, panel: null });
    useEffect(() => {
        // The packaged toolbar has no overflow-content slot and mounts its
        // panel only while open. Follow native menu mounts and responsive changes.
        const sync = () => {
            const trigger = toolbar.querySelector<HTMLButtonElement>('[data-slot="toolbar.more"]');
            const panel = toolbar.querySelector<HTMLElement>(".docx-toolbar__more-panel");
            setMenu((previous) => previous.trigger === trigger && previous.panel === panel
                ? previous : { trigger, panel });
        };
        const observer = new MutationObserver(sync);
        observer.observe(toolbar, { childList: true, subtree: true });
        sync();
        return () => observer.disconnect();
    }, [toolbar]);

    if (menu.trigger) return (
        <>
            {menu.panel && createPortal(
                <>
                    <DropdownButton
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5"
                        aria-pressed={open}
                        onClick={() => {
                            onToggle();
                            menu.trigger?.click();
                            menu.trigger?.focus({ preventScroll: true });
                        }}
                    >
                        <ListTree aria-hidden="true" className="h-4 w-4" />
                        Navigation pane
                        {open && <Check aria-hidden="true" className="ml-auto h-4 w-4" />}
                    </DropdownButton>
                    {canResolveAll && RESOLVE_ALL.map(({ action, label, Icon }) => (
                        <DropdownButton
                            key={action}
                            className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5"
                            onClick={() => {
                                resolveAll(action);
                                menu.trigger?.click();
                                menu.trigger?.focus({ preventScroll: true });
                            }}
                        >
                            <Icon aria-hidden="true" className="h-4 w-4" />
                            {label}
                        </DropdownButton>
                    ))}
                </>,
                menu.panel,
            )}
            {warning}
        </>
    );

    return (
        <>
        {createPortal(
        <span data-toolbar-fixed="" className="ml-auto flex flex-none items-center">
            <Dropdown>
                <DropdownTrigger asChild>
                    <TextButtonUI size="icon-xs" aria-label="More" title="More" className="h-6">
                        <Ellipsis aria-hidden="true" className="h-4 w-4" />
                    </TextButtonUI>
                </DropdownTrigger>
                <DropdownContent align="end">
                    <DropdownCheckboxItem checked={open} onCheckedChange={onToggle}>
                        <ListTree aria-hidden="true" className="h-4 w-4" />
                        Navigation pane
                    </DropdownCheckboxItem>
                    {canResolveAll && (
                        <>
                            <DropdownSeparator />
                            {RESOLVE_ALL.map(({ action, label, Icon }) => (
                                <DropdownItem key={action} onSelect={() => resolveAll(action)}>
                                    <Icon aria-hidden="true" className="h-4 w-4" />
                                    {label}
                                </DropdownItem>
                            ))}
                        </>
                    )}
                </DropdownContent>
            </Dropdown>
        </span>,
        toolbar,
        )}
        {warning}
        </>
    );
}
