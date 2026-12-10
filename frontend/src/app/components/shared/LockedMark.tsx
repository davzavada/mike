import { Lock } from "lucide-react";
import { cn } from "@/app/lib/utils";

/**
 * The padlock beside a file's name while the file is locked against changes.
 * Renders nothing for a file that is not locked.
 */
export function LockedMark({
    lockedAt,
    className,
}: {
    lockedAt: string | null | undefined;
    className?: string;
}) {
    if (!lockedAt) return null;
    return (
        <span
            role="img"
            aria-label="Locked"
            title="Locked"
            className={cn("inline-flex shrink-0 text-gray-500", className)}
        >
            <Lock aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
        </span>
    );
}
