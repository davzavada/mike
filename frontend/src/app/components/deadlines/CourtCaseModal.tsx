"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, RefreshCw, Unplug } from "lucide-react";
import { Modal } from "@/app/components/modals/Modal";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";
import type { CourtCase, CourtCaseEvent } from "@/app/components/shared/types";
import { formatDay } from "@/app/lib/deadlineUrgency";
import {
    disconnectCourtCase,
    markCourtCaseSeen,
    refreshCourtCase,
} from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { cn } from "@/app/lib/utils";

interface CourtCaseModalProps {
    /** The case to show; null closes the dialog. */
    courtCase: CourtCase | null;
    onClose: () => void;
    /** The case as the server has it after a re-read or after it was looked at. */
    onChanged: (courtCase: CourtCase) => void;
    onDisconnected: (courtCaseId: string) => void;
    /** Start a deadline for this case's project and folder. */
    onAddDeadline?: (courtCase: CourtCase) => void;
}

export function CourtCaseModal(props: CourtCaseModalProps) {
    // Keyed by the case, so another case starts with its own news and no error.
    return props.courtCase ? (
        <CourtCaseDetail key={props.courtCase.id} {...props} courtCase={props.courtCase} />
    ) : null;
}

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-[11px] uppercase tracking-wide text-gray-500">{label}</dt>
            <dd className="mt-0.5 text-sm text-gray-900 [overflow-wrap:anywhere]">{children}</dd>
        </div>
    );
}

function dateTime(iso: string): string {
    return new Date(iso).toLocaleString(undefined, {
        day: "numeric",
        month: "numeric",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function EventRow({ event, isNew }: { event: CourtCaseEvent; isNew: boolean }) {
    return (
        <li
            data-new={isNew || undefined}
            className={cn(
                "flex items-start gap-3 rounded-lg px-2 py-1.5",
                isNew && "bg-blue-50",
            )}
        >
            <span className="w-20 shrink-0 text-xs tabular-nums text-gray-500">
                {formatDay(event.date)}
            </span>
            <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-x-2">
                    <span
                        className={cn(
                            "text-sm text-gray-900 [overflow-wrap:anywhere]",
                            event.cancelled && "text-gray-400 line-through",
                        )}
                    >
                        {event.label}
                    </span>
                    {isNew && <span className="text-xs font-medium text-blue-700">New</span>}
                    {event.cancelled && <span className="text-xs text-gray-500">Cancelled</span>}
                </span>
                {event.other && (
                    <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-gray-600">
                        <span className="font-medium">{event.other.case_number}</span>
                        <span>{event.other.court_name}</span>
                    </span>
                )}
                {event.attributes && event.attributes.length > 0 && (
                    <dl className="mt-1 flex flex-col gap-y-0.5 text-xs">
                        {event.attributes.map((attribute) => (
                            // A value that does not fit beside its label goes under it whole.
                            <div key={attribute.code} className="flex flex-wrap gap-x-3">
                                <dt className="text-gray-500">{attribute.label}</dt>
                                <dd className="min-w-0 text-gray-800 [overflow-wrap:anywhere]">
                                    {attribute.value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                )}
            </span>
        </li>
    );
}

function CourtCaseDetail({
    courtCase,
    onClose,
    onChanged,
    onDisconnected,
    onAddDeadline,
}: CourtCaseModalProps & { courtCase: CourtCase }) {
    // What was new when the dialog opened stays marked while it is open,
    // although looking at it is what stops it being new.
    const [fresh] = useState(
        () => new Set(courtCase.events.filter((event) => event.is_new).map((event) => event.key)),
    );
    const [newlyRead, setNewlyRead] = useState<ReadonlySet<string>>(new Set());
    const [busy, setBusy] = useState<"refresh" | "disconnect" | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const onChangedRef = useRef(onChanged);
    onChangedRef.current = onChanged;
    const hadNews = courtCase.new_count > 0;
    const caseId = courtCase.id;

    useEffect(() => {
        if (!hadNews) return;
        let cancelled = false;
        markCourtCaseSeen(caseId)
            .then((seen) => {
                if (!cancelled) onChangedRef.current(seen);
            })
            // Unrecorded, the events are simply new again next time.
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
        // Once per opening: marking it seen is what turns `hadNews` off.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [caseId]);

    async function refresh() {
        if (busy) return;
        setBusy("refresh");
        setError(null);
        try {
            const read = await refreshCourtCase(caseId);
            setNewlyRead(new Set(read.events.filter((event) => event.is_new).map((event) => event.key)));
            // Read with the dialog open, so it has been looked at.
            onChanged(read.new_count > 0 ? await markCourtCaseSeen(caseId) : read);
        } catch (err: unknown) {
            setError(userFacingApiError(err, "Could not read the case from infoSoud."));
        } finally {
            setBusy(null);
        }
    }

    async function disconnect() {
        setBusy("disconnect");
        setError(null);
        try {
            await disconnectCourtCase(caseId);
            onDisconnected(caseId);
            onClose();
        } catch (err: unknown) {
            setConfirming(false);
            setError(userFacingApiError(err, "Could not disconnect the court case."));
        } finally {
            setBusy(null);
        }
    }

    const hearing = courtCase.next_hearing;
    return (
        <>
            <Modal
                open
                onClose={onClose}
                size="lg"
                breadcrumbs={[courtCase.project_name, courtCase.case_number]}
                secondaryAction={
                    courtCase.can_edit
                        ? {
                              label: "Disconnect",
                              icon: <Unplug className="h-4 w-4" />,
                              variant: "danger",
                              onClick: () => setConfirming(true),
                              disabled: !!busy,
                          }
                        : undefined
                }
                cancelAction={false}
                primaryAction={
                    courtCase.can_edit
                        ? {
                              label: busy === "refresh" ? "Checking..." : "Check now",
                              icon: <RefreshCw className="h-4 w-4" />,
                              onClick: () => void refresh(),
                              disabled: !!busy,
                          }
                        : undefined
                }
            >
                <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto py-1">
                    {error && (
                        <p role="alert" className="text-sm text-red-600">
                            {error}
                        </p>
                    )}
                    {courtCase.last_error === "not_found" && (
                        <p role="alert" className="text-sm text-amber-700">
                            infoSoud no longer has this case at this court. What is shown
                            here is what it last reported.
                        </p>
                    )}
                    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
                        <Fact label="Court">{courtCase.court_name}</Fact>
                        <Fact label="Case number">
                            {courtCase.url ? (
                                <a
                                    href={courtCase.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-1 text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    {courtCase.case_number}
                                    <ExternalLink aria-hidden="true" className="h-3 w-3" />
                                    <span className="sr-only">Open in infoSoud</span>
                                </a>
                            ) : (
                                courtCase.case_number
                            )}
                        </Fact>
                        {courtCase.subject && <Fact label="Subject">{courtCase.subject}</Fact>}
                        {courtCase.state && (
                            <Fact label="State">
                                {courtCase.state}
                                {courtCase.state_since && (
                                    <span className="text-gray-500 tabular-nums">
                                        {" "}
                                        {formatDay(courtCase.state_since)}
                                    </span>
                                )}
                            </Fact>
                        )}
                        {courtCase.legal_force_on && (
                            <Fact label="Legal force">{formatDay(courtCase.legal_force_on)}</Fact>
                        )}
                        {hearing && (
                            <Fact label="Next hearing">
                                <span className="tabular-nums">{formatDay(hearing.date)}</span>
                                {hearing.time && <span className="tabular-nums"> {hearing.time}</span>}
                                {hearing.room && (
                                    <span className="block text-xs text-gray-600">{hearing.room}</span>
                                )}
                            </Fact>
                        )}
                        {courtCase.folder_name && <Fact label="Folder">{courtCase.folder_name}</Fact>}
                    </dl>

                    <section aria-label="Course of proceedings">
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-2 px-2">
                            <h2 className="text-[11px] font-medium uppercase tracking-wide text-gray-500">
                                Course of proceedings
                            </h2>
                            {onAddDeadline && courtCase.can_edit && (
                                <button
                                    type="button"
                                    onClick={() => onAddDeadline(courtCase)}
                                    className="rounded text-xs font-medium text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    Add deadline
                                </button>
                            )}
                        </div>
                        {courtCase.events.length === 0 ? (
                            <p className="px-2 py-3 text-xs text-gray-400">
                                {courtCase.last_checked_at
                                    ? "infoSoud lists no events for this case."
                                    : "The case will be read from infoSoud shortly."}
                            </p>
                        ) : (
                            <ul className="flex flex-col">
                                {courtCase.events.map((event) => (
                                    <EventRow
                                        key={event.key}
                                        event={event}
                                        isNew={fresh.has(event.key) || newlyRead.has(event.key)}
                                    />
                                ))}
                            </ul>
                        )}
                        <p className="mt-3 px-2 text-xs text-gray-500">
                            infoSoud does not say when a decision was delivered, so a
                            deadline that runs from delivery has to be added by hand.
                        </p>
                        {courtCase.source_valid_at && (
                            <p className="mt-1 px-2 text-xs text-gray-400">
                                <span>Court&apos;s data as of</span>{" "}
                                <span className="tabular-nums">
                                    {dateTime(courtCase.source_valid_at)}
                                </span>
                            </p>
                        )}
                    </section>
                </div>
            </Modal>
            <ConfirmPopup
                open={confirming}
                title="Stop following this case?"
                message="Its hearings and the cases followed from it are removed from the project too."
                confirmLabel="Disconnect"
                confirmVariant="danger"
                confirmStatus={busy === "disconnect" ? "loading" : "idle"}
                onConfirm={() => void disconnect()}
                onCancel={() => setConfirming(false)}
            />
        </>
    );
}
