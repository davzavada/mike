"use client";

import { useSyncExternalStore, type SVGProps } from "react";
import { ProjectSvgIcon } from "@/app/components/shared/FolderSvgIcon";
import {
    DEFAULT_PROJECT_COLOR,
    type ProjectColorId,
} from "@/app/lib/projectColors";
import {
    getSidebarPreference,
    saveSidebarPreference,
    subscribeSidebarPreference,
    withProjectColor,
} from "@/app/lib/sidebarPreference";

/** The icon colour the person gave a project; the usual one until they do. */
export function useProjectColor(
    projectId: string | null | undefined,
): ProjectColorId {
    return useSyncExternalStore(
        subscribeSidebarPreference,
        () =>
            (projectId && getSidebarPreference().projectColors[projectId]) ||
            DEFAULT_PROJECT_COLOR,
        () => DEFAULT_PROJECT_COLOR,
    );
}

/** Use the colour now, remember it in this browser and with the account. */
export function setProjectColor(projectId: string, color: ProjectColorId) {
    const preference = getSidebarPreference();
    const next = withProjectColor(preference, projectId, color);
    if (next !== preference) saveSidebarPreference(next);
}

/** A project's binder icon in the colour the person gave that project. */
export function ProjectIcon({
    projectId,
    ...props
}: Omit<SVGProps<SVGSVGElement>, "ref" | "color"> & {
    projectId: string | null | undefined;
    open?: boolean;
}) {
    return <ProjectSvgIcon color={useProjectColor(projectId)} {...props} />;
}
