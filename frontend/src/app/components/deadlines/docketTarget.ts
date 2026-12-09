// Where a new deadline or court case goes: the project (and its folders) the
// dialog was opened in, or, from the Deadlines page, one the person picks.

import { useEffect, useState } from "react";
import type { Folder, Project } from "@/app/components/shared/types";
import { useWorkspaceParam } from "@/app/contexts/WorkspaceContext";
import { getProject, listProjects } from "@/app/lib/mikeApi";
import type { ModalSelectOption } from "@/app/components/modals/ModalSelect";

/** The project a dialog was opened in. */
export type DocketProject = {
    id: string;
    name: string;
    folders?: readonly Folder[];
};

export const WHOLE_PROJECT = "";

/** A folder's name with those above it: "Přílohy / Znalecké posudky". */
function folderPath(folder: Folder, byId: Map<string, Folder>): string {
    const names = [folder.name];
    let parent = folder.parent_folder_id ? byId.get(folder.parent_folder_id) : undefined;
    // A cycle cannot be saved, but a list read mid-move must not hang the page.
    for (let depth = 0; parent && depth < 20; depth++) {
        names.unshift(parent.name);
        parent = parent.parent_folder_id ? byId.get(parent.parent_folder_id) : undefined;
    }
    return names.join(" / ");
}

export function folderOptions(folders: readonly Folder[]): ModalSelectOption[] {
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    return [
        { value: WHOLE_PROJECT, label: "Whole project" },
        ...folders
            .map((folder) => ({ value: folder.id, label: folderPath(folder, byId) }))
            .sort((a, b) => a.label.localeCompare(b.label)),
    ];
}

/**
 * The project and folder choice of a dialog. With `fixed` the project is
 * given; without it the workspace's projects are offered and the chosen
 * one's folders are read.
 */
export function useDocketTarget(open: boolean, fixed: DocketProject | null) {
    const workspace = useWorkspaceParam();
    const [projects, setProjects] = useState<Project[] | null>(null);
    const [projectId, setProjectId] = useState(fixed?.id ?? "");
    const [loaded, setLoaded] = useState<{ id: string; folders: Folder[] } | null>(null);
    const fixedId = fixed?.id;

    useEffect(() => {
        if (!open || fixedId) return;
        let cancelled = false;
        listProjects({ workspace })
            .then((rows) => {
                if (!cancelled) setProjects(rows);
            })
            .catch(() => {
                if (!cancelled) setProjects([]);
            });
        return () => {
            cancelled = true;
        };
    }, [open, fixedId, workspace]);

    useEffect(() => {
        if (!open || !projectId || fixed?.folders) return;
        let cancelled = false;
        getProject(projectId)
            .then((project) => {
                if (!cancelled) setLoaded({ id: projectId, folders: project.folders ?? [] });
            })
            .catch(() => {
                if (!cancelled) setLoaded({ id: projectId, folders: [] });
            });
        return () => {
            cancelled = true;
        };
    }, [open, projectId, fixed?.folders]);

    const folders = fixed?.folders ?? (loaded?.id === projectId ? loaded.folders : []);
    return {
        projectId,
        setProjectId,
        /** Offered only when the dialog was not opened in a project. */
        projectOptions: fixed
            ? null
            : (projects ?? []).map((project) => ({ value: project.id, label: project.name })),
        folderOptions: folderOptions(folders),
    };
}
