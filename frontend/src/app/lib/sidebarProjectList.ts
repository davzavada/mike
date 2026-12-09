// The sidebar's Projects list: the pinned projects first, in the order they
// were pinned, then the most recent others, as in Legora.
import { PERSONAL_WORKSPACE } from "@mike/client";
import type { Project } from "@/app/components/shared/types";

/** Whether a project belongs to the workspace the sidebar is showing. */
export function projectInWorkspace(
    project: Pick<Project, "org_id">,
    workspaceId: string | null | undefined,
): boolean {
    if (!workspaceId) return true;
    if (workspaceId === PERSONAL_WORKSPACE) return !project.org_id;
    return project.org_id === workspaceId;
}

/**
 * Splits the list into its pinned and recent parts. A pinned project is
 * taken from the recent list when it is there, else from `pinnedLookup`
 * (fetched on its own); one that resolves to nothing (deleted, no longer
 * shared, not loaded yet) or belongs to another workspace is left out.
 * `recentLimit` counts only the recent part.
 */
export function sidebarProjectRows({
    recent,
    pinnedIds,
    pinnedLookup,
    recentLimit,
    workspaceId,
}: {
    recent: Project[];
    pinnedIds: readonly string[];
    pinnedLookup: ReadonlyMap<string, Project | null>;
    recentLimit: number;
    workspaceId: string | null | undefined;
}): { pinned: Project[]; recent: Project[] } {
    const recentById = new Map(recent.map((project) => [project.id, project]));
    const pinned: Project[] = [];
    for (const id of pinnedIds) {
        const project = recentById.get(id) ?? pinnedLookup.get(id) ?? null;
        if (project && projectInWorkspace(project, workspaceId)) {
            pinned.push(project);
        }
    }
    const pinnedSet = new Set(pinnedIds);
    return {
        pinned,
        recent: recent
            .filter((project) => !pinnedSet.has(project.id))
            .slice(0, recentLimit),
    };
}

/** Pinned ids the loaded recent list does not cover, to fetch on their own. */
export function pinnedProjectIdsToFetch(
    recent: Project[],
    pinnedIds: readonly string[],
    pinnedLookup: ReadonlyMap<string, Project | null>,
): string[] {
    const loaded = new Set(recent.map((project) => project.id));
    return pinnedIds.filter((id) => !loaded.has(id) && !pinnedLookup.has(id));
}
