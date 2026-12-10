"use client";

import { useEffect, useState } from "react";
import { SvgAssetIcon } from "@/app/components/ui/svg-asset-icon";
import ide from "../../../../public/icons/features/ide-new.svg";
import { useRouter } from "next/navigation";
import { EmptyState } from "@/app/components/ui/empty-state";
import { PillButtonUI } from "@mike/ui";
import { ProjectPickerModal } from "@/app/components/modals/ProjectPickerModal";
import { NewProjectModal } from "@/app/components/projects/NewProjectModal";
import type { Project } from "@/app/components/shared/types";
import { useProjectPicker } from "@/app/hooks/useProjectPicker";
import { LIQUID_GLASS_FLAT_CLASS } from "@/app/components/ui/liquid-surface";
import { cn } from "@/app/lib/utils";
import { listProjectsPage } from "@/app/lib/mikeApi";
import { useWorkspaceParam } from "@/app/contexts/WorkspaceContext";
import { FolderSkeuoIcon } from "@/app/components/shared/AppSidebarSkeuoIcons";
import { LIQUID_GLASS_HOVER_CLASS } from "@/app/components/ui/liquid-surface";

const RECENT_PROJECT_COUNT = 5;

export default function IdePage() {
    const router = useRouter();
    const projectPicker = useProjectPicker();
    const [newProjectOpen, setNewProjectOpen] = useState(false);
    const workspace = useWorkspaceParam();
    // The projects last worked on, to reopen in one click. A failed load
    // just leaves the list out: Open project still offers every project.
    const [recentProjects, setRecentProjects] = useState<Project[]>([]);
    useEffect(() => {
        const controller = new AbortController();
        listProjectsPage({
            limit: RECENT_PROJECT_COUNT,
            workspace,
            scope: "mine",
            sortKey: "updated",
            sortDirection: "desc",
            signal: controller.signal,
        })
            .then((projects) => {
                if (!controller.signal.aborted) setRecentProjects(projects);
            })
            .catch(() => {
                if (!controller.signal.aborted) setRecentProjects([]);
            });
        return () => controller.abort();
    }, [workspace]);

    function openSelectedProject() {
        if (!projectPicker.selectedId) return;
        router.push(`/projects/${projectPicker.selectedId}/assistant/chat?ide=1`);
    }

    function openCreatedProject(project: Project) {
        router.push(`/projects/${project.id}/assistant/chat?ide=1`);
    }

    return (
        <div className="flex h-full min-h-0">
            <div
                className={cn(
                    "my-2 ml-2 mr-3 flex min-h-0 flex-1 items-center justify-center rounded-2xl px-8 pb-[76px] md:my-3",
                    LIQUID_GLASS_FLAT_CLASS,
                )}
            >
                <EmptyState
                    className="w-full max-w-md"
                    icon={
                        <SvgAssetIcon
                            src={ide}
                            width={32}
                            height={32}
                        />
                    }
                    title="Integrated Drafting Environment"
                    description={
                        projectPicker.error ??
                        "Open a Project to start drafting and reviewing with the help of the Project Assistant."
                    }
                    tone={projectPicker.error ? "error" : "default"}
                    action={
                        <div className="flex flex-wrap gap-2">
                            <PillButtonUI
                                tone="black"
                                size="sm"
                                onClick={() => void projectPicker.openPicker()}
                                loading={projectPicker.loading}
                            >
                                Open project
                            </PillButtonUI>
                            <PillButtonUI
                                tone="white"
                                size="sm"
                                onClick={() => setNewProjectOpen(true)}
                            >
                                New project
                            </PillButtonUI>
                            {recentProjects.length > 0 && (
                                <nav
                                    aria-label="Recent projects"
                                    className="mt-6 w-full basis-full"
                                >
                                    <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                                        Recent projects
                                    </p>
                                    <ul className="space-y-0.5">
                                        {recentProjects.map((project) => (
                                            <li key={project.id}>
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        router.push(
                                                            `/projects/${project.id}/assistant/chat?ide=1`,
                                                        )
                                                    }
                                                    className={cn(
                                                        "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-gray-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40",
                                                        LIQUID_GLASS_HOVER_CLASS,
                                                    )}
                                                >
                                                    <FolderSkeuoIcon className="h-4 w-4 shrink-0" />
                                                    <span className="min-w-0 truncate">
                                                        {project.name}
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                </nav>
                            )}
                        </div>
                    }
                />
            </div>

            <ProjectPickerModal
                open={projectPicker.open}
                onClose={projectPicker.closePicker}
                projects={projectPicker.projects ?? []}
                loading={projectPicker.loading}
                selectedId={projectPicker.selectedId}
                onSelect={projectPicker.setSelectedId}
                breadcrumbs={["IDE", "Open project"]}
                primaryAction={{
                    label: "Open",
                    variant: "blue",
                    type: "button",
                    onClick: openSelectedProject,
                    disabled: !projectPicker.selectedId,
                }}
            />

            <NewProjectModal
                open={newProjectOpen}
                onClose={() => setNewProjectOpen(false)}
                onCreated={openCreatedProject}
            />
        </div>
    );
}
