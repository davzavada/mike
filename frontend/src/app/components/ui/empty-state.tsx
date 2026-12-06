"use client";

import type { ReactNode } from "react";
import { cn } from "@/app/lib/utils";

type EmptyStateProps = {
    /** Rendered at 20px in a muted 40px tile; pass the bare icon, the wrapper sizes it. */
    icon?: ReactNode;
    title: ReactNode;
    description?: ReactNode;
    /** Usually a `PillButtonUI`. */
    action?: ReactNode;
    tone?: "default" | "error";
    className?: string;
};

/**
 * The standard "nothing here yet" block: icon tile, heading, muted
 * body copy and an optional call to action. Drop it inside `TableEmptyState`
 * for tables, or use it standalone for panels.
 */
export function EmptyState({
    icon,
    title,
    description,
    action,
    tone = "default",
    className,
}: EmptyStateProps) {
    return (
        <div
            data-slot="empty-state"
            className={cn("flex flex-col items-start text-left", className)}
        >
            {icon ? (
                <span
                    data-slot="empty-state-icon"
                    aria-hidden="true"
                    className="mb-4 inline-flex size-10 items-center justify-center rounded-lg bg-muted text-foreground [&>*]:h-5 [&>*]:w-5"
                >
                    {icon}
                </span>
            ) : null}
            <p className="text-lg font-semibold tracking-tight text-foreground">
                {title}
            </p>
            {description ? (
                <p
                    data-slot="empty-state-description"
                    className={cn(
                        "mt-1 max-w-xs text-sm",
                        tone === "error" ? "text-red-500" : "text-muted-foreground",
                    )}
                >
                    {description}
                </p>
            ) : null}
            {action ? <div className="mt-4">{action}</div> : null}
        </div>
    );
}
