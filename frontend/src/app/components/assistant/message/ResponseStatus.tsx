import { useEffect, useRef, useState } from "react";
import { MikeIcon } from "@mike/ui";

/**
 * `waiting`: the response has paused to ask the user for input or approval.
 * The icon stops spinning but does not show "done", because nothing has been
 * delivered yet.
 */
export type StatusState = "active" | "waiting" | "error" | null;

export function ResponseStatus({ status }: { status: StatusState }) {
    const [showDone, setShowDone] = useState(false);
    const [doneVisible, setDoneVisible] = useState(false);
    const wasActiveRef = useRef(false);

    const isActive = status === "active";
    const isWaiting = status === "waiting";
    const isError = status === "error";

    useEffect(() => {
        const wasActive = wasActiveRef.current;
        wasActiveRef.current = isActive;

        let raf = 0;
        let doneTimeout = 0;
        // "Done" marks a delivered response, so stopping to ask the user is
        // not a finish. Once answered, the reply continues in a later
        // message, which shows its own "done".
        if (wasActive && !isActive && !isWaiting) {
            raf = window.requestAnimationFrame(() => {
                setShowDone(true);
                setDoneVisible(true);
                doneTimeout = window.setTimeout(
                    () => setDoneVisible(false),
                    1500,
                );
            });
        } else if (!wasActive && isActive) {
            raf = window.requestAnimationFrame(() => {
                setShowDone(false);
                setDoneVisible(false);
            });
        }

        return () => {
            window.cancelAnimationFrame(raf);
            if (doneTimeout) window.clearTimeout(doneTimeout);
        };
    }, [isActive, isWaiting]);

    // The icon alone carries the state, so say it once per change for
    // screen readers. Only this line is live; the streamed answer is not.
    const statusText = isActive
        ? "Mike is responding"
        : isWaiting
          ? "Waiting for your input"
          : isError
            ? "Response failed"
            : showDone && doneVisible
              ? "Response complete"
              : "";

    return (
        <div className="w-full h-9 flex items-center mb-2">
            <span role="status" aria-live="polite" className="sr-only">
                {statusText}
            </span>
            <MikeIcon
                spin={isActive}
                done={showDone && doneVisible}
                error={isError}
                mike={!isError && !(showDone && doneVisible)}
                size={22}
            />
        </div>
    );
}
