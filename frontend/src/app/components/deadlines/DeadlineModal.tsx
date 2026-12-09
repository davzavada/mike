"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Modal } from "@/app/components/modals/Modal";
import { ModalSelect } from "@/app/components/modals/ModalSelect";
import { ModalTextarea } from "@/app/components/modals/ModalTextarea";
import { FieldLabel, FormTextInput } from "@/app/components/ui/form-field";
import type { Deadline } from "@/app/components/shared/types";
import { createDeadline, deleteDeadline, updateDeadline } from "@/app/lib/mikeApi";
import { userFacingApiError } from "@/app/lib/userFacingError";
import { WHOLE_PROJECT, useDocketTarget, type DocketProject } from "./docketTarget";

interface DeadlineModalProps {
    open: boolean;
    /** The deadline to change; null adds a new one. */
    deadline: Deadline | null;
    /** The project the dialog was opened in; null lets the person choose. */
    project: DocketProject | null;
    /** The folder a new deadline starts in. */
    folderId?: string | null;
    onClose: () => void;
    onSaved: (deadline: Deadline) => void;
    onDeleted: (deadlineId: string) => void;
}

export function DeadlineModal(props: DeadlineModalProps) {
    // Mounted only while open, so each opening starts from the row's values.
    return props.open ? <DeadlineForm {...props} /> : null;
}

function DeadlineForm({
    open,
    deadline,
    project,
    folderId,
    onClose,
    onSaved,
    onDeleted,
}: DeadlineModalProps) {
    const fixed: DocketProject | null = deadline
        ? { id: deadline.project_id, name: deadline.project_name, folders: project?.folders }
        : project;
    const target = useDocketTarget(open, fixed);
    const [title, setTitle] = useState(deadline?.title ?? "");
    const [dueOn, setDueOn] = useState(deadline?.due_on ?? "");
    const [dueTime, setDueTime] = useState(deadline?.due_time ?? "");
    const [note, setNote] = useState(deadline?.note ?? "");
    const [folder, setFolder] = useState(deadline?.folder_id ?? folderId ?? WHOLE_PROJECT);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const hearing = deadline?.kind === "hearing";
    const readOnly = !!deadline && !deadline.can_edit;
    const formId = "deadline-form";
    const ready = !!title.trim() && !!dueOn && !!target.projectId;

    async function save() {
        if (!ready || saving || readOnly) return;
        setSaving(true);
        setError(null);
        try {
            const shared = { note: note.trim() || null, folder_id: folder || null };
            const saved = deadline
                ? await updateDeadline(
                      deadline.id,
                      // A hearing's name and date are the court's.
                      hearing
                          ? shared
                          : { ...shared, title: title.trim(), due_on: dueOn, due_time: dueTime || null },
                  )
                : await createDeadline(target.projectId, {
                      ...shared,
                      title: title.trim(),
                      due_on: dueOn,
                      due_time: dueTime || null,
                  });
            onSaved(saved);
            onClose();
        } catch (err: unknown) {
            setError(userFacingApiError(err, "Could not save the deadline."));
        } finally {
            setSaving(false);
        }
    }

    async function remove() {
        if (!deadline || saving) return;
        setSaving(true);
        setError(null);
        try {
            await deleteDeadline(deadline.id);
            onDeleted(deadline.id);
            onClose();
        } catch (err: unknown) {
            setError(userFacingApiError(err, "Could not delete the deadline."));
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
            breadcrumbs={[
                fixed?.name ?? "Deadlines",
                deadline ? (hearing ? "Hearing" : "Edit deadline") : "New deadline",
            ]}
            secondaryAction={
                deadline && !readOnly && !hearing
                    ? {
                          label: "Delete",
                          icon: <Trash2 className="h-4 w-4" />,
                          variant: "danger",
                          onClick: () => void remove(),
                          disabled: saving,
                      }
                    : undefined
            }
            cancelAction={{ label: "Cancel", onClick: onClose, disabled: saving }}
            primaryAction={
                readOnly
                    ? undefined
                    : {
                          label: saving ? "Saving..." : deadline ? "Save" : "Add",
                          type: "submit",
                          form: formId,
                          disabled: !ready || saving,
                      }
            }
        >
            <form
                id={formId}
                className="flex flex-col gap-5 py-1"
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                {target.projectOptions && (
                    <div>
                        <FieldLabel htmlFor="deadline-project">Project</FieldLabel>
                        <ModalSelect
                            id="deadline-project"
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
                    <FieldLabel htmlFor="deadline-title">Name</FieldLabel>
                    <FormTextInput
                        id="deadline-title"
                        value={title}
                        onChange={(event) => setTitle(event.target.value)}
                        placeholder="What is due"
                        maxLength={300}
                        autoFocus={!deadline}
                        disabled={saving || readOnly || hearing}
                    />
                </div>
                <div className="flex flex-wrap gap-4">
                    <div className="min-w-40 flex-1">
                        <FieldLabel htmlFor="deadline-date">Date</FieldLabel>
                        <FormTextInput
                            id="deadline-date"
                            type="date"
                            value={dueOn}
                            onChange={(event) => setDueOn(event.target.value)}
                            disabled={saving || readOnly || hearing}
                        />
                    </div>
                    <div className="min-w-32 flex-1">
                        <FieldLabel htmlFor="deadline-time">Time (optional)</FieldLabel>
                        <FormTextInput
                            id="deadline-time"
                            type="time"
                            value={dueTime}
                            onChange={(event) => setDueTime(event.target.value)}
                            disabled={saving || readOnly || hearing}
                        />
                    </div>
                </div>
                {hearing && (
                    <p className="-mt-2 text-xs text-gray-500">
                        The date of a hearing follows the court&apos;s record in infoSoud.
                    </p>
                )}
                <div>
                    <FieldLabel htmlFor="deadline-folder">Folder</FieldLabel>
                    <ModalSelect
                        id="deadline-folder"
                        value={folder}
                        options={target.folderOptions}
                        onChange={setFolder}
                        disabled={saving || readOnly || !target.projectId}
                    />
                </div>
                <div>
                    <FieldLabel htmlFor="deadline-note">Note</FieldLabel>
                    <ModalTextarea
                        id="deadline-note"
                        value={note}
                        onChange={(event) => setNote(event.target.value)}
                        maxLength={2000}
                        disabled={saving || readOnly}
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
