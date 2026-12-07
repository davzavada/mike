import type { ReactNode } from "react";
import { displayFilename } from "@mike/client";
export { TextCardUI } from "./TextCardUI";

type EventDotColor = "green" | "gray" | "red";

function EventConnector() {
    return (
        <div
            aria-hidden="true"
            data-slot="event-connector"
            className="absolute w-px bg-gray-200 top-[13px] left-[3px] translate-x-[-50%] h-full"
        />
    );
}

/**
 * One step of the activity timeline: a small dot and a compact label. Dots
 * are quiet grays (darker for a finished step, lighter for a neutral or
 * stopped one); only a failure is red, so only failures draw the eye.
 */
export function EventBlockUI({
    showConnector,
    isStreaming,
    dotColor = "green",
    children,
}: {
    showConnector?: boolean;
    isStreaming?: boolean;
    dotColor?: EventDotColor;
    children: ReactNode;
}) {
    const dot =
        dotColor === "green"
            ? { state: "done", className: "bg-gray-400" }
            : dotColor === "red"
              ? { state: "failed", className: "bg-red-400" }
              : { state: "neutral", className: "bg-gray-300" };
    return (
        <div className="relative flex items-start text-xs leading-5 text-gray-500">
            {showConnector && <EventConnector />}
            {isStreaming ? (
                <div
                    data-dot="running"
                    className="mt-[7px] size-1.5 shrink-0 rounded-full border border-gray-400 border-t-transparent animate-spin"
                />
            ) : (
                <div
                    data-dot={dot.state}
                    className={`mt-[7px] size-1.5 shrink-0 rounded-full ${dot.className}`}
                />
            )}
            <div className="ml-2 min-w-0 flex-1 whitespace-normal break-words">
                {children}
            </div>
        </div>
    );
}

/**
 * A source an event step names (a file, a case, a statute): its icon and
 * name, and a button when the step can open it.
 */
export function EventSourceUI({
    name,
    icon,
    onClick,
    isStreaming,
}: {
    name: string;
    icon?: ReactNode;
    /** Opens the source; ignored while the step is still running. */
    onClick?: () => void;
    isStreaming?: boolean;
}) {
    const content = (
        <>
            {icon}
            <span className="truncate">
                {displayFilename(name)}
                {isStreaming && "..."}
            </span>
        </>
    );
    return !isStreaming && onClick ? (
        <button
            type="button"
            onClick={onClick}
            className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left align-middle transition-colors hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
        >
            {content}
        </button>
    ) : (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
            {content}
        </span>
    );
}

export function DocReadBlockUI({
    filename,
    fileIcon,
    onClick,
    showConnector,
    isStreaming,
    interrupted,
}: {
    filename?: string;
    fileIcon?: ReactNode;
    onClick?: () => void;
    showConnector?: boolean;
    isStreaming?: boolean;
    /** The turn ended before the read reported its result. */
    interrupted?: boolean;
}) {

    return (
        <EventBlockUI
            showConnector={showConnector}
            isStreaming={isStreaming}
            dotColor={interrupted ? "gray" : "green"}
        >
            <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 font-medium">
                    {isStreaming ? "Reading" : interrupted ? "Read stopped" : "Read"}
                </span>
                {filename ? (
                    <EventSourceUI
                        name={filename}
                        icon={fileIcon}
                        onClick={onClick}
                        isStreaming={isStreaming}
                    />
                ) : isStreaming ? (
                    <span>...</span>
                ) : null}
            </div>
        </EventBlockUI>
    );
}

export function DocFindBlockUI({
    filename,
    query,
    totalMatches,
    isStreaming,
    interrupted,
    showConnector,
    onClick,
}: {
    filename: string;
    query: string;
    totalMatches: number;
    isStreaming?: boolean;
    /** The turn ended before the find reported its matches. */
    interrupted?: boolean;
    showConnector?: boolean;
    onClick?: () => void;
}) {
    // A find that never reported has no match count, not zero matches.
    const matchSuffix =
        isStreaming || interrupted
            ? ""
            : ` (${totalMatches} ${totalMatches === 1 ? "match" : "matches"})`;

    return (
        <EventBlockUI
            showConnector={showConnector}
            isStreaming={isStreaming}
            dotColor={!interrupted && totalMatches > 0 ? "green" : "gray"}
        >
            <span className="font-medium">
                {isStreaming ? "Finding" : interrupted ? "Find stopped" : "Found"}
            </span>{" "}
            <span>
                &ldquo;{query}&rdquo;{matchSuffix}
                <span className="ml-1 text-gray-400">in </span>
                {!isStreaming && onClick ? (
                    <button
                        type="button"
                        onClick={onClick}
                        className="cursor-pointer text-left text-gray-400 transition-colors hover:text-gray-700"
                    >
                        {displayFilename(filename)}
                    </button>
                ) : (
                    <span className="text-gray-400">{displayFilename(filename)}</span>
                )}
                {isStreaming && "..."}
            </span>
        </EventBlockUI>
    );
}

export function DocEditBlockUI({
    label,
    filename,
    fileIcon,
    detail,
    onClick,
    showConnector,
    isStreaming,
    dotColor = "green",
    labelTone = "default",
}: {
    label: string;
    filename?: string;
    fileIcon?: ReactNode;
    detail?: ReactNode;
    onClick?: () => void;
    showConnector?: boolean;
    isStreaming?: boolean;
    dotColor?: EventDotColor;
    labelTone?: "default" | "error";
}) {
    return (
        <EventBlockUI
            showConnector={showConnector}
            isStreaming={isStreaming}
            dotColor={dotColor}
        >
            <span
                className={`font-medium ${labelTone === "error" ? "text-red-500" : ""}`}
            >
                {label}
            </span>
            {filename && (
                <span className="ml-1 inline-flex min-w-0 align-middle">
                    <EventSourceUI
                        name={filename}
                        icon={fileIcon}
                        onClick={onClick}
                        isStreaming={isStreaming}
                    />
                </span>
            )}
            {detail && <span className="ml-1 text-gray-400">{detail}</span>}
        </EventBlockUI>
    );
}
