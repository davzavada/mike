"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/app/lib/utils";

/**
 * A labelled row that opens the options under it. For settings most people
 * never change: they stay out of the way until asked for. The content is not
 * rendered while closed. It keeps its own state unless `open` is given.
 */
export function Disclosure({
    label,
    children,
    defaultOpen = false,
    open: controlledOpen,
    onOpenChange,
    className,
    contentClassName,
}: {
    label: string;
    children: ReactNode;
    defaultOpen?: boolean;
    /** Set to control the row from outside, with `onOpenChange`. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    className?: string;
    contentClassName?: string;
}) {
    const [ownOpen, setOwnOpen] = useState(defaultOpen);
    const open = controlledOpen ?? ownOpen;
    const contentId = useId();
    return (
        <div className={className}>
            <button
                type="button"
                aria-expanded={open}
                aria-controls={open ? contentId : undefined}
                onClick={() => {
                    setOwnOpen(!open);
                    onOpenChange?.(!open);
                }}
                className="flex items-center gap-1.5 rounded-md text-sm font-medium text-gray-700 outline-none transition-colors hover:text-gray-950 focus-visible:ring-2 focus-visible:ring-blue-500/40"
            >
                <ChevronDown
                    aria-hidden="true"
                    className={cn(
                        "h-4 w-4 shrink-0 text-gray-500 transition-transform",
                        !open && "-rotate-90",
                    )}
                />
                {label}
            </button>
            {open ? (
                <div id={contentId} className={cn("mt-3", contentClassName)}>
                    {children}
                </div>
            ) : null}
        </div>
    );
}
