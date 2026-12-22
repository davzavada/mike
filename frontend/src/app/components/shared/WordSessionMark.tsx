import { Lock } from "lucide-react";
import type { WordSession } from "@/app/components/shared/types";
import { cn } from "@/app/lib/utils";

/** "14:32" for today, with the date in front for any other day. */
function sinceLabel(since: string): string {
    const date = new Date(since);
    const time = date.toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
    });
    return date.toDateString() === new Date().toDateString()
        ? time
        : `${date.toLocaleDateString()} ${time}`;
}

/** Who has the document open in Word, as one sentence. */
export function wordSessionLabel(session: WordSession, ownUserId?: string): string {
    const since = sinceLabel(session.since);
    if (session.user_id === ownUserId) return `You have it open in Word since ${since}`;
    return session.user_name
        ? `${session.user_name} has it open in Word since ${since}`
        : `Open in Word since ${since}`;
}

/**
 * The red padlock beside a file somebody has open in desktop Word. Renders
 * nothing for any other file.
 */
export function WordSessionMark({
    session,
    ownUserId,
    className,
}: {
    session: WordSession | null | undefined;
    ownUserId?: string;
    className?: string;
}) {
    if (!session) return null;
    const label = wordSessionLabel(session, ownUserId);
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            className={cn("inline-flex shrink-0 text-red-600", className)}
        >
            <Lock aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
        </span>
    );
}
