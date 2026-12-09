"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/app/components/modals/Modal";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { FieldLabel, FormTextInput } from "@/app/components/ui/form-field";
import type { CourtCase, InfosoudCourt } from "@/app/components/shared/types";
import { connectCourtCase, listInfosoudCourts } from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { CourtPicker } from "./CourtPicker";
import { WHOLE_PROJECT, useDocketTarget, type DocketProject } from "./docketTarget";

interface ConnectCourtCaseModalProps {
    open: boolean;
    project: DocketProject | null;
    folderId?: string | null;
    onClose: () => void;
    onConnected: (courtCase: CourtCase) => void;
}

// The list is the same for everybody and does not change while the page is open.
let courtsCache: InfosoudCourt[] | null = null;

export function ConnectCourtCaseModal(props: ConnectCourtCaseModalProps) {
    return props.open ? <ConnectForm {...props} /> : null;
}

function ConnectForm({ open, project, folderId, onClose, onConnected }: ConnectCourtCaseModalProps) {
    const target = useDocketTarget(open, project);
    const [courts, setCourts] = useState<InfosoudCourt[]>(courtsCache ?? []);
    const [caseNumber, setCaseNumber] = useState("");
    const [court, setCourt] = useState("");
    const [folder, setFolder] = useState(folderId ?? WHOLE_PROJECT);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const formId = "connect-court-case-form";
    const ready = !!caseNumber.trim() && !!court && !!target.projectId;

    useEffect(() => {
        if (courtsCache) return;
        const controller = new AbortController();
        listInfosoudCourts(controller.signal)
            .then((rows) => {
                courtsCache = rows;
                setCourts(rows);
            })
            .catch((err: unknown) => {
                if (!controller.signal.aborted)
                    setError(userFacingApiError(err, "Could not load the list of courts."));
            });
        return () => controller.abort();
    }, []);

    async function connect() {
        if (!ready || saving) return;
        setSaving(true);
        setError(null);
        try {
            const connected = await connectCourtCase({
                projectId: target.projectId,
                caseNumber: caseNumber.trim(),
                court,
                folderId: folder || null,
            });
            onConnected(connected);
            onClose();
        } catch (err: unknown) {
            setError(userFacingApiError(err, "Could not connect the court case."));
        } finally {
            setSaving(false);
        }
    }

    return (
        <Modal
            open={open}
            onClose={onClose}
            size="md"
            className="h-auto"
            breadcrumbs={[project?.name ?? "Deadlines", "Connect court case"]}
            cancelAction={{ label: "Cancel", onClick: onClose, disabled: saving }}
            primaryAction={{
                label: saving ? "Connecting..." : "Connect",
                type: "submit",
                form: formId,
                disabled: !ready || saving,
            }}
        >
            <form
                id={formId}
                className="flex flex-col gap-5 py-1"
                onSubmit={(event) => {
                    event.preventDefault();
                    void connect();
                }}
            >
                <p className="text-sm text-gray-600">
                    Mike reads the case from infoSoud every morning and shows what is new.
                    infoSoud covers district, regional and high courts and the Supreme Court,
                    not the Supreme Administrative Court, the Constitutional Court or
                    insolvency proceedings.
                </p>
                {target.projectOptions && (
                    <div>
                        <FieldLabel htmlFor="court-case-project">Project</FieldLabel>
                        <ModalSelect
                            id="court-case-project"
                            value={target.projectId}
                            options={target.projectOptions}
                            onChange={(value) => {
                                target.setProjectId(value);
                                setFolder(WHOLE_PROJECT);
                            }}
                            placeholder="Choose a project"
                            disabled={saving}
                        />
                    </div>
                )}
                <div>
                    <FieldLabel htmlFor="court-case-number">Case number</FieldLabel>
                    <FormTextInput
                        id="court-case-number"
                        value={caseNumber}
                        onChange={(event) => setCaseNumber(event.target.value)}
                        placeholder="16 C 220/2020"
                        maxLength={60}
                        autoFocus
                        autoComplete="off"
                        disabled={saving}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="court-case-court">Court</FieldLabel>
                    <CourtPicker
                        id="court-case-court"
                        courts={courts}
                        value={court}
                        onChange={setCourt}
                        disabled={saving}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="court-case-folder">Folder</FieldLabel>
                    <ModalSelect
                        id="court-case-folder"
                        value={folder}
                        options={target.folderOptions}
                        onChange={setFolder}
                        disabled={saving || !target.projectId}
                    />
                </div>
                {/* In the form, not the footer: beside three buttons a phone has no room for it. */}
                {error && (
                    <p role="alert" className="text-sm text-red-600">
                        {error}
                    </p>
                )}
            </form>
        </Modal>
    );
}

/** For tests: forget the courts that were loaded. */
export function resetCourtsCache(): void {
    courtsCache = null;
}
