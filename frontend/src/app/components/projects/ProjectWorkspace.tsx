"use client";

import {
    createContext,
    type ReactNode,
    use,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import {
    createTabularReview,
    deleteProject,
    getProject,
    getProjectAccess,
    getProjectPeople,
    grantProjectAccess,
    listProjectChats,
    revokeProjectAccess,
    updateProject,
    type ProjectGrant,
} from "@/app/lib/mikeApi";
import type {
    Chat,
    ColumnConfig,
    ContentVisibility,
    Folder as ProjectFolder,
    Project,
} from "@/app/components/shared/types";
import { TableToolbar } from "@/app/components/shared/TableToolbar";
import { TabPillButtonUI } from "@mike/ui";
import { NewTRModal } from "@/app/components/tabular/NewTRModal";
import { ConfirmPopup } from "@/app/components/popups/ConfirmPopup";
import {
    PermissionDeniedPopup,
    type AccessContact,
} from "@/app/components/popups/PermissionDeniedPopup";
import { AccessModal } from "@/app/components/modals/AccessModal";
import { notifyError } from "@/app/lib/userFacingError";
import { useAssignLatest } from "@/app/hooks/useLatestRef";
import {
    listenForProjectActions,
    notifyProjectRemoved,
    takeQueuedProjectAction,
    type ProjectAction,
} from "@/app/lib/projectActions";
import { useAuth } from "@/app/contexts/AuthContext";
import { DocumentWorkspaceScope } from "@/app/contexts/WorkspaceContext";
import { useItemWorkspace } from "@/app/hooks/useItemWorkspace";
import {
    type Capability,
    type ProjectRole,
    can,
    roleFromLoaded,
} from "@/app/lib/permissions";
import { ProjectDetailsModal } from "./ProjectDetailsModal";
import { ProjectMemoryModal } from "./ProjectMemoryModal";
import {
    ProjectPageHeader,
    type ProjectWorkspaceSection,
} from "./ProjectPageParts";

/**
 * A denied action: the sentence for the popup plus which role the action is
 * reserved for. A plain string means the strictest tier, admin.
 *
 * The third shape is for rules that are not rungs on the ladder at all — the
 * server asks "did you create this row?", which no role can answer for you.
 * Those carry their own sentence, and deliberately offer nobody to ask,
 * because there is nobody who could grant it.
 */
export type OwnerGate =
    | string
    | { action: string; requiredRole: "owner" | "editor" }
    | { title?: string; message: string };

/**
 * Turn a gate into `PermissionDeniedPopup` props, so every surface renders
 * the same gate the same way instead of re-deriving `requiredRole` inline.
 */
export function permissionDeniedProps(
    gate: OwnerGate | null,
    contacts?: AccessContact[] | null,
) {
    if (gate && typeof gate === "object" && "message" in gate) {
        return {
            open: true,
            title: gate.title,
            message: gate.message,
            contacts: null,
        };
    }
    return {
        open: !!gate,
        action: typeof gate === "string" ? gate : gate?.action,
        requiredRole:
            typeof gate === "string" ? ("owner" as const) : gate?.requiredRole,
        contacts,
    };
}

type ProjectWorkspaceValue = {
    projectId: string;
    project: Project | null;
    setProject: React.Dispatch<React.SetStateAction<Project | null>>;
    folders: ProjectFolder[];
    setFolders: React.Dispatch<React.SetStateAction<ProjectFolder[]>>;
    projectLoading: boolean;
    activeSection: ProjectWorkspaceSection;
    search: string;
    setSearch: (search: string) => void;
    projectChats: Chat[] | null;
    setProjectChats: React.Dispatch<React.SetStateAction<Chat[] | null>>;
    projectChatsLoading: boolean;
    ensureProjectChats: () => Promise<Chat[]>;
    prefetchProjectSections: () => void;
    creatingReview: boolean;
    /** Opens the project's agent, with these documents attached if given. */
    createChat: (documentIds?: string[]) => void;
    /** Opens the new-review dialog, preselecting these documents if given. */
    openNewReview: (documentIds?: string[]) => void;
    /** Opens the project's sharing (access) dialog. */
    openAccess: () => void;
    /** What the Upload menu offers, in the page header and the toolbar. */
    documentUploadActions: Record<
        DocumentUploadActionKind,
        (() => void) | null
    >;
    setDocumentUploadHeaderAction: (
        kind: DocumentUploadActionKind,
        action: (() => void) | null,
    ) => void;
    setDocumentFolderBreadcrumbs: React.Dispatch<
        React.SetStateAction<Array<{ label: string; onClick: () => void }>>
    >;
    setOwnerOnlyAction: React.Dispatch<React.SetStateAction<OwnerGate | null>>;
    /**
     * The caller's role on this project, or `null` while the project row is
     * still in flight — an explicit "not known yet", never a guess. Surfaces
     * that render an affordance should disable it while this is null rather
     * than assume either answer.
     */
    accessRole: ProjectRole | null;
    /**
     * Capability check against the caller's role — mirror of the server.
     * Answers `false` while the role is unknown, so a gated affordance is
     * closed until the server has told us it may open.
     */
    canDo: (capability: Capability) => boolean;
};

const ProjectWorkspaceContext =
    createContext<ProjectWorkspaceValue | null>(null);

/** The document sources the project header's Upload menu offers. */
export type DocumentUploadActionKind =
    | "savedFiles"
    | "uploadFiles"
    | "uploadFolder"
    | "gmailImport"
    | "driveImport";

/** The project workspace, or null outside a project's pages. */
export function useOptionalProjectWorkspace() {
    return useContext(ProjectWorkspaceContext);
}

export function useProjectWorkspace() {
    const value = useContext(ProjectWorkspaceContext);
    if (!value) {
        throw new Error(
            "useProjectWorkspace must be used inside ProjectWorkspaceProvider",
        );
    }
    return value;
}

function activeSectionFromSegments(
    segments: string[],
): ProjectWorkspaceSection {
    if (segments[0] === "assistant") return "assistant";
    if (segments[0] === "tabular-reviews") return "reviews";
    return "documents";
}

function shouldShowWorkspaceShell(segments: string[]) {
    if (segments.length === 0) return true;
    if (segments.length === 2 && segments[0] === "folders") return true;
    if (segments.length !== 1) return false;
    return segments[0] === "assistant" || segments[0] === "tabular-reviews";
}

export function ProjectWorkspaceProvider({
    projectId,
    children,
}: {
    projectId: string;
    children: ReactNode;
}) {
    const [project, setProject] = useState<Project | null>(null);
    const [folders, setFolders] = useState<ProjectFolder[]>([]);
    const [projectLoading, setProjectLoading] = useState(true);
    const [searchBySection, setSearchBySection] = useState<
        Record<ProjectWorkspaceSection, string>
    >({ documents: "", assistant: "", reviews: "" });
    const [projectChats, setProjectChats] = useState<Chat[] | null>(null);
    const [projectChatsLoading, setProjectChatsLoading] = useState(false);
    const [accessModalOpen, setAccessModalOpen] = useState(false);
    const openAccess = useCallback(() => setAccessModalOpen(true), []);
    // Direct access grants, loaded only when the share dialog is opened: every
    // project page would otherwise pay for a roster nobody looked at.
    const [grants, setGrants] = useState<ProjectGrant[] | null>(null);
    // The grant list failed to load. `grants` stays null so the Access panel
    // says the list is unavailable instead of rendering an empty list, which
    // reads as "nobody has access to this project".
    const [grantsUnavailable, setGrantsUnavailable] = useState(false);
    const [projectReloadToken, setProjectReloadToken] = useState(0);
    const [projectDetailsOpen, setProjectDetailsOpen] = useState(false);
    // The sidebar's "View details" opens the dialog read-only even for an
    // admin; its "Edit project" and the header's item open it editable.
    const [projectDetailsReadOnly, setProjectDetailsReadOnly] =
        useState(false);
    // A request from the sidebar's project menu, waiting for the project
    // row (and with it the caller's role) when that is not loaded yet.
    // Kept with the project it is for: the layout outlives a navigation to
    // another project, whose dialogs it must not open.
    const [sidebarRequest, setSidebarRequest] = useState<{
        projectId: string;
        action: ProjectAction;
    } | null>(null);
    const sidebarAction =
        sidebarRequest?.projectId === projectId ? sidebarRequest.action : null;
    const [projectMemoryOpen, setProjectMemoryOpen] = useState(false);
    const [ownerOnlyAction, setOwnerOnlyAction] = useState<OwnerGate | null>(
        null,
    );
    const [deleteProjectConfirmOpen, setDeleteProjectConfirmOpen] =
        useState(false);
    const [deleteProjectStatus, setDeleteProjectStatus] = useState<
        "idle" | "deleting" | "deleted"
    >("idle");
    const [newTRModalOpen, setNewTRModalOpen] = useState(false);
    const [newTRDocumentIds, setNewTRDocumentIds] = useState<
        string[] | undefined
    >(undefined);
    const [creatingReview, setCreatingReview] = useState(false);
    const [documentUploadActions, setDocumentUploadActions] = useState<{
        savedFiles: (() => void) | null;
        uploadFiles: (() => void) | null;
        uploadFolder: (() => void) | null;
        gmailImport: (() => void) | null;
        driveImport: (() => void) | null;
    }>({
        savedFiles: null,
        uploadFiles: null,
        uploadFolder: null,
        gmailImport: null,
        driveImport: null,
    });
    const [documentFolderBreadcrumbs, setDocumentFolderBreadcrumbs] = useState<
        Array<{ label: string; onClick: () => void }>
    >([]);
    const segments = useSelectedLayoutSegments();
    const activeSection = activeSectionFromSegments(segments);
    const showShell = shouldShowWorkspaceShell(segments);
    const router = useRouter();
    const { user } = useAuth();
    const projectChatsPromiseRef = useRef<Promise<Chat[]> | null>(null);

    useEffect(() => {
        // A new projectId is a new answer to "who am I here?". This provider
        // lives in the [id] layout, which the App Router keeps mounted across
        // dynamic-param navigation — so without this reset the PREVIOUS
        // project's row, and therefore its role, stays live for the whole
        // fetch window. An admin of project A navigating into project B they
        // can only view kept admin affordances (Delete included) until B's
        // row arrived: `roleKnown` was true, so nothing was disabled and
        // `denyUnlessLoading` never suppressed a thing. Unknown-while-loading
        // only protects anyone if loading actually starts from unknown.
        setProject(null);
        setFolders([]);
        setProjectChats(null);
        setProjectChatsLoading(false);
        setDocumentFolderBreadcrumbs([]);
        projectChatsPromiseRef.current = null;
    }, [projectId]);

    useEffect(() => {
        // Only a request found is set: a second run of this effect (React's
        // development double-invoke) finds the queue empty and must not
        // clear what the first run took.
        const queued = takeQueuedProjectAction(projectId);
        if (queued) setSidebarRequest({ projectId, action: queued });
        return listenForProjectActions(projectId, (action) =>
            setSidebarRequest({ projectId, action }),
        );
    }, [projectId]);

    const setDocumentUploadHeaderAction = useCallback(
        (
            kind: DocumentUploadActionKind,
            action: (() => void) | null,
        ) => {
            setDocumentUploadActions((current) => ({
                ...current,
                [kind]: action,
            }));
        },
        [],
    );

    const openProjectRoot = useCallback(() => {
        router.push(`/projects/${projectId}`);
    }, [projectId, router]);

    // The agent and file pages load their own copy of the project, so the
    // workspace fetches it there only when one of its dialogs needs it.
    const needProject =
        showShell ||
        ((sidebarAction !== null || accessModalOpen) && project === null);
    useEffect(() => {
        if (!needProject) {
            setProjectLoading(false);
            return;
        }
        let cancelled = false;
        setProjectLoading(true);
        getProject(projectId)
            .then((loaded) => {
                if (cancelled) return;
                setProject(loaded);
                setFolders(loaded.folders ?? []);
            })
            .catch((error) => {
                if (cancelled) return;
                // Without this the workspace just renders as an empty
                // project: no documents, no chats, no explanation.
                setProject(null);
                setFolders([]);
                setSidebarRequest(null);
                setAccessModalOpen(false);
                notifyError(error, {
                    action: "load this project",
                    dedupeKey: `project-load:${projectId}`,
                    onRetry: () =>
                        setProjectReloadToken((token) => token + 1),
                });
            })
            .finally(() => {
                if (!cancelled) setProjectLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [projectId, needProject, projectReloadToken]);

    const search = searchBySection[activeSection];
    const setSearch = useCallback(
        (value: string) =>
            setSearchBySection((prev) => ({
                ...prev,
                [activeSection]: value,
            })),
        [activeSection],
    );

    const ensureProjectChats = useCallback(() => {
        if (projectChats) return Promise.resolve(projectChats);
        if (projectChatsPromiseRef.current) return projectChatsPromiseRef.current;

        setProjectChatsLoading(true);
        const promise = listProjectChats(projectId)
            .then((loaded) => {
                setProjectChats(loaded);
                return loaded;
            })
            .catch((error) => {
                console.error("[project assistant] failed to load", error);
                setProjectChats([]);
                return [];
            })
            .finally(() => {
                projectChatsPromiseRef.current = null;
                setProjectChatsLoading(false);
            });
        projectChatsPromiseRef.current = promise;
        return promise;
    }, [projectChats, projectId]);

    // The memory dialog owns its own reads and writes; this keeps the loaded
    // project row agreeing with them.
    const syncProjectMemoryEnabled = useCallback((enabled: boolean) => {
        // Called on every memory load and poll; only a real change may
        // produce a new project object, or the whole workspace re-renders
        // every few seconds while a curator runs.
        setProject((current) =>
            current && current.memory_enabled !== enabled
                ? { ...current, memory_enabled: enabled }
                : current,
        );
    }, []);

    const prefetchProjectSections = useCallback(() => {
        void ensureProjectChats();
    }, [ensureProjectChats]);

    // Role derived from the loaded project. Until it arrives the role is
    // *unknown* — not "admin", which is what this used to assume so the shell
    // would not flash disabled controls. Assuming the top of the ladder while
    // waiting means every gate stands open during the window in which we know
    // least, and a viewer who clicks Delete in that window gets a confirmation
    // dialog for an action the server will refuse. Unknown is its own answer:
    // `canDo` says no, affordances stay disabled, and no refusal popup accuses
    // the user of lacking a role we have not looked up yet.
    const accessRole: ProjectRole | null = roleFromLoaded(project);
    const roleKnown = accessRole !== null;
    const canDo = useCallback(
        (capability: Capability) => can(accessRole, capability),
        [accessRole],
    );
    /**
     * Refuse an action, explaining only when we can. While the role is
     * unknown the caller is not told "only an admin can do this" — we do not
     * know that they are not one — the click simply does nothing, because the
     * control that produced it is disabled anyway.
     */
    const denyUnlessLoading = useCallback(
        (gate: OwnerGate) => {
            if (roleKnown) setOwnerOnlyAction(gate);
        },
        [roleKnown],
    );

    const refreshGrantsRef = useRef<(() => void) | null>(null);
    const refreshGrants = useCallback(async () => {
        try {
            const access = await getProjectAccess(projectId);
            setGrants(access.grants);
            setGrantsUnavailable(false);
        } catch (error) {
            setGrantsUnavailable(true);
            notifyError(error, {
                action: "load who has access",
                dedupeKey: `project-access:${projectId}`,
                onRetry: () => refreshGrantsRef.current?.(),
            });
        }
    }, [projectId]);

    // "Retry" re-runs the current closure, not the one that failed.
    useAssignLatest(refreshGrantsRef, () => void refreshGrants());

    useEffect(() => {
        setGrants(null);
        setGrantsUnavailable(false);
    }, [projectId]);

    useEffect(() => {
        // The grant list is the management surface and the server now only
        // serves it at access.manage — the Access modal's role pickers, its
        // one consumer, render only at that tier anyway. Below admin the
        // modal shows the /people roster, so there is nothing to fetch and
        // no point collecting a 403 on every open.
        // `grantsUnavailable` also stops this from re-firing forever once a
        // load has failed: the user retries from the notice.
        if (
            accessModalOpen &&
            grants === null &&
            !grantsUnavailable &&
            canDo("access.manage")
        )
            void refreshGrants();
    }, [accessModalOpen, grants, grantsUnavailable, refreshGrants, canDo]);

    const createChat = useCallback(
        (documentIds?: string[]) => {
            if (!canDo("content.edit")) {
                denyUnlessLoading({
                    action: "create a chat",
                    requiredRole: "editor",
                });
                return;
            }
            const add = documentIds?.length
                ? `?add=${documentIds.map(encodeURIComponent).join(",")}`
                : "";
            router.push(`/projects/${projectId}/assistant/chat${add}`);
        },
        [projectId, router, canDo, denyUnlessLoading],
    );

    const openNewReview = useCallback((documentIds?: string[]) => {
        // Creating a review is member-tier server-side (POST /tabular-review
        // gates on content.edit) — stop viewers before the modal, not after
        // an unexplained failed submit.
        if (!canDo("content.edit")) {
            denyUnlessLoading({
                action: "create a tabular review",
                requiredRole: "editor",
            });
            return;
        }
        setNewTRDocumentIds(documentIds?.length ? documentIds : undefined);
        setNewTRModalOpen(true);
    }, [canDo, denyUnlessLoading]);

    async function handleCreateReview(
        title: string,
        _projectId: string | undefined,
        documentIds: string[] | undefined,
        columnsConfig: ColumnConfig[] | null | undefined,
        documentGrouping: "document" | "folder" | undefined,
        model: string,
        _accessAssignments: {
            email: string;
            role: import("@/app/lib/mikeApi").AccessAssignmentRole;
        }[],
    ) {
        // Project-owned reviews inherit their project's organization and
        // access exactly, so modal-level standalone assignments are ignored.
        void _accessAssignments;
        setCreatingReview(true);
        try {
            const readyDocs =
                project?.documents?.filter((d) => d.status === "ready") ?? [];
            const review = await createTabularReview({
                title: title || undefined,
                document_ids: documentIds ?? readyDocs.map((d) => d.id),
                columns_config: columnsConfig ?? [],
                document_grouping: documentGrouping,
                model,
                project_id: projectId,
            });
            router.push(`/projects/${projectId}/tabular-reviews/${review.id}`);
        } finally {
            setCreatingReview(false);
        }
    }

    async function handleProjectDetailsSave(values: {
        name: string;
        cmNumber: string;
        practice: string;
        visibility?: ContentVisibility;
    }) {
        if (!canDo("access.manage")) {
            denyUnlessLoading({
                action: "edit project details",
                requiredRole: "owner",
            });
            return;
        }
        const name = values.name.trim();
        const cmNumber = values.cmNumber.trim();
        const practice = values.practice.trim();
        if (!name) return;
        const updated = await updateProject(projectId, {
            name,
            cm_number: cmNumber,
            practice: practice || null,
            ...(values.visibility ? { visibility: values.visibility } : {}),
        });
        setProject((prev) =>
            prev
                ? {
                      ...prev,
                      name: updated.name,
                      cm_number: updated.cm_number,
                      practice: updated.practice,
                      visibility: updated.visibility ?? prev.visibility,
                  }
                : updated,
        );
    }

    function requestProjectDelete() {
        if (!canDo("container.delete")) {
            denyUnlessLoading("delete this project");
            return;
        }
        setDeleteProjectStatus("idle");
        setDeleteProjectConfirmOpen(true);
    }

    // Opens what the sidebar asked for once the role is known. Reads the
    // latest closures, so the gate checks the role of the loaded project.
    const runSidebarActionRef = useRef<(action: ProjectAction) => void>(
        () => {},
    );
    useAssignLatest(runSidebarActionRef, (action: ProjectAction) => {
        if (action === "details" || action === "edit") {
            setProjectDetailsReadOnly(action === "details");
            setProjectDetailsOpen(true);
        } else if (action === "access") {
            setAccessModalOpen(true);
        } else {
            requestProjectDelete();
        }
    });
    useEffect(() => {
        if (!sidebarAction || project?.id !== projectId) return;
        setSidebarRequest(null);
        runSidebarActionRef.current(sidebarAction);
    }, [project, projectId, sidebarAction]);

    async function confirmProjectDelete() {
        if (deleteProjectStatus === "deleting") return;
        setDeleteProjectStatus("deleting");
        try {
            await deleteProject(projectId);
            setDeleteProjectStatus("deleted");
            notifyProjectRemoved(projectId);
            window.setTimeout(() => router.push("/projects"), 500);
        } catch (error) {
            // The dialog otherwise drops back to its resting state with the
            // project still listed, which reads as "nothing happened".
            setDeleteProjectStatus("idle");
            notifyError(error, {
                action: "delete this project",
                dedupeKey: `project-delete:${projectId}`,
                // Retry re-opens the confirmation rather than deleting from
                // the notice: a destructive action is always confirmed.
                onRetry: () => setDeleteProjectConfirmOpen(true),
            });
        }
    }

    const value = useMemo<ProjectWorkspaceValue>(
        () => ({
            projectId,
            project,
            setProject,
            folders,
            setFolders,
            projectLoading,
            activeSection,
            search,
            setSearch,
            projectChats,
            setProjectChats,
            projectChatsLoading,
            ensureProjectChats,
            prefetchProjectSections,
            creatingReview,
            createChat,
            openNewReview,
            openAccess,
            documentUploadActions,
            setDocumentUploadHeaderAction,
            setDocumentFolderBreadcrumbs,
            setOwnerOnlyAction,
            accessRole,
            canDo,
        }),
        [
            projectId,
            project,
            folders,
            projectLoading,
            activeSection,
            search,
            setSearch,
            projectChats,
            projectChatsLoading,
            ensureProjectChats,
            prefetchProjectSections,
            creatingReview,
            createChat,
            openNewReview,
            openAccess,
            documentUploadActions,
            setDocumentUploadHeaderAction,
            accessRole,
            canDo,
        ],
    );

    // Pickers and uploads anywhere in the project use the project's own
    // workspace; unknown until the project has loaded.
    const projectOrgId = project ? (project.org_id ?? null) : undefined;
    // Opening a project opens its workspace.
    useItemWorkspace(project?.id, projectOrgId);

    // Sharing, also opened from the agent's header (Share) without the shell.
    const accessModal = (
        <>
            {project && (
                <AccessModal
                    open={accessModalOpen}
                    onClose={() => setAccessModalOpen(false)}
                    resource={project}
                    fetchAccess={getProjectPeople}
                    currentUserEmail={user?.email ?? null}
                    // Both identifiers: a roster row without an email
                    // would otherwise offer the caller a Remove that locks
                    // them out of their own project.
                    currentUserId={user?.id ?? null}
                    breadcrumb={[
                        "Projects",
                        project.name +
                            (project.cm_number
                                ? ` (${project.cm_number})`
                                : ""),
                        "Access",
                    ]}
                    access={{
                        grants: grants ?? [],
                        grantsUnavailable,
                        orgId: project.org_id ?? null,
                        ownerLabel: "Project owners",
                        canManage: canDo("access.manage"),
                        visibility: project.visibility ?? "private",
                        onGrant: async (email, role) => {
                            await grantProjectAccess(
                                projectId,
                                email,
                                role,
                            );
                            await refreshGrants();
                        },
                        onRevoke: async (email) => {
                            await revokeProjectAccess(projectId, email);
                            await refreshGrants();
                        },
                    }}
                />
            )}
        </>
    );

    // Also rendered without the shell: the agent's explorer starts a review
    // from a file ("Add to Tabular Review").
    const newReviewModal = (
        <NewTRModal
            open={newTRModalOpen}
            onClose={() => setNewTRModalOpen(false)}
            onAdd={handleCreateReview}
            projectId={projectId}
            initialDocumentIds={newTRDocumentIds}
            projectDocs={
                project?.documents?.filter((d) => d.status === "ready") ?? []
            }
            projectFolders={folders}
            projectName={project?.name}
            projectCmNumber={project?.cm_number}
        />
    );

    // The project's own dialogs, also opened without the shell (from the
    // sidebar's project menu on the agent and file pages).
    const projectDialogs = (
        <>
            <PermissionDeniedPopup
                {...permissionDeniedProps(
                    ownerOnlyAction,
                    project?.admin_contacts,
                )}
                onClose={() => setOwnerOnlyAction(null)}
            />

            <ProjectDetailsModal
                open={projectDetailsOpen}
                project={project}
                canEdit={canDo("access.manage") && !projectDetailsReadOnly}
                onClose={() => setProjectDetailsOpen(false)}
                onSave={handleProjectDetailsSave}
                onShareProject={() => {
                    setProjectDetailsOpen(false);
                    setAccessModalOpen(true);
                }}
            />

            <ConfirmPopup
                open={deleteProjectConfirmOpen}
                title="Delete project?"
                message="This will permanently delete the project and its related documents, chats, and tabular reviews."
                confirmLabel="Delete"
                confirmVariant="danger"
                confirmStatus={
                    deleteProjectStatus === "deleting"
                        ? "loading"
                        : deleteProjectStatus === "deleted"
                          ? "complete"
                          : "idle"
                }
                cancelLabel="Cancel"
                onCancel={() => {
                    if (deleteProjectStatus === "deleting") return;
                    setDeleteProjectConfirmOpen(false);
                    setDeleteProjectStatus("idle");
                }}
                onConfirm={() => void confirmProjectDelete()}
            />
        </>
    );

    if (!showShell) {
        return (
            <ProjectWorkspaceContext.Provider value={value}>
                <DocumentWorkspaceScope orgId={projectOrgId}>
                    {children}
                    {newReviewModal}
                    {accessModal}
                    {projectDialogs}
                </DocumentWorkspaceScope>
            </ProjectWorkspaceContext.Provider>
        );
    }

    return (
        <ProjectWorkspaceContext.Provider value={value}>
            <DocumentWorkspaceScope orgId={projectOrgId}>
                <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                    <ProjectPageHeader
                        project={project}
                        search={search}
                        activeSection={activeSection}
                        creatingReview={creatingReview}
                        canManageProject={canDo("access.manage")}
                        roleKnown={roleKnown}
                        onBackToProjects={() => router.push("/projects")}
                        onProjectRoot={openProjectRoot}
                        onOpenDetails={() => {
                            setProjectDetailsReadOnly(false);
                            setProjectDetailsOpen(true);
                        }}
                        onOpenMemory={() => setProjectMemoryOpen(true)}
                        onDeleteProject={requestProjectDelete}
                        onSearchChange={setSearch}
                        onOpenAccess={() => setAccessModalOpen(true)}
                        onNewChat={() => void createChat()}
                        onNewReview={() => openNewReview()}
                        onSavedFiles={documentUploadActions.savedFiles}
                        onUploadFiles={documentUploadActions.uploadFiles}
                        onUploadFolder={documentUploadActions.uploadFolder}
                        onGmailImport={documentUploadActions.gmailImport}
                        onDriveImport={documentUploadActions.driveImport}
                        documentFolderBreadcrumbs={documentFolderBreadcrumbs}
                    />

                    {children}

                    {newReviewModal}
                    {accessModal}

                    {projectDialogs}

                    <ProjectMemoryModal
                        key={projectId}
                        open={projectMemoryOpen}
                        onClose={() => setProjectMemoryOpen(false)}
                        projectId={projectId}
                        projectName={project?.name ?? null}
                        projectLoading={projectLoading}
                        canEdit={canDo("content.edit")}
                        canManage={canDo("access.manage")}
                        onMemoryEnabledChange={syncProjectMemoryEnabled}
                    />
                </div>
            </DocumentWorkspaceScope>
        </ProjectWorkspaceContext.Provider>
    );
}

export function ProjectSectionToolbar({
    actions,
    backAction,
}: {
    actions?: ReactNode;
    backAction?: (() => void) | null;
}) {
    const { activeSection, projectId, search, setSearch } =
        useProjectWorkspace();
    const router = useRouter();

    return (
        <TableToolbar
            items={
                backAction
                    ? []
                    : [
                          { id: "documents", label: "Documents" },
                          { id: "assistant", label: "Chats" },
                          { id: "reviews", label: "Tabular Reviews" },
                      ]
            }
            active={activeSection}
            onChange={(next) => {
                const href =
                    next === "assistant"
                        ? `/projects/${projectId}/assistant`
                        : next === "reviews"
                          ? `/projects/${projectId}/tabular-reviews`
                          : `/projects/${projectId}`;
                router.push(href);
            }}
            leading={
                backAction ? (
                    <TabPillButtonUI onClick={backAction} className="pl-2">
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Back
                    </TabPillButtonUI>
                ) : undefined
            }
            search={{ value: search, onChange: setSearch }}
            actions={actions}
        />
    );
}

export function ProjectWorkspaceLayout({
    params,
    children,
}: {
    params: Promise<{ id: string }>;
    children: ReactNode;
}) {
    const { id } = use(params);
    return (
        <ProjectWorkspaceProvider projectId={id}>
            {children}
        </ProjectWorkspaceProvider>
    );
}
