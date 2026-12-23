"use client";

import { SelectionActionsMenu } from "@/app/components/shared/SelectionActionsMenu";
import {
    type Dispatch,
    type SetStateAction,
    useCallback,
    useEffect,
    useMemo,
    useState,
} from "react";
import { useRouter } from "next/navigation";
import { chooseDocxSaveTarget } from "@/app/lib/docxEditSession";
import { FolderPlus } from "lucide-react";
import {
    createGoogleDrivePickerSession,
    createProjectFolder,
    deleteProjectFolder,
    getProject,
    importGoogleDriveFiles,
    moveDocumentToFolder,
    moveSubfolderToFolder,
    renameProjectDocument,
    renameProjectFolder,
    resolveProjectFolderPath,
    uploadProjectDocument,
    uploadProjectDocuments,
} from "@/app/lib/mikeApi";
import type { Document } from "@/app/components/shared/types";
import { AddDocumentsModal } from "@/app/components/modals/AddDocumentsModal";
import {
    DocTable,
    type DocTableFolderBreadcrumb,
    type DocTableSelectionActions,
    type DocTableFolder,
} from "@/app/components/documents/DocTable";
import { TabPillButtonUI } from "@mike/ui";
import { DocumentUploadMenu } from "@/app/components/shared/DocumentUploadMenu";
import { ProjectSectionToolbar, useProjectWorkspace } from "./ProjectWorkspace";
import { GmailImportModal } from "./GmailImportModal";
import { openGoogleDrivePicker } from "@/app/lib/googlePicker";
import { notifyError } from "@/app/lib/userFacingError";

interface Props {
    projectId: string;
    folderId?: string | null;
}

const PROJECT_DIRECTORY_PAGE_SIZE = 40;

export function ProjectDocumentsView({ projectId, folderId = null }: Props) {
    const router = useRouter();
    const workspace = useProjectWorkspace();
    const {
        project,
        setProject,
        folders,
        setFolders,
        projectLoading,
        prefetchProjectSections,
        search,
        setOwnerOnlyAction,
        setDocumentFolderBreadcrumbs,
        documentUploadActions,
        setDocumentUploadHeaderAction,
        accessRole,
        canDo,
    } = workspace;
    // Null while the project row is in flight. The folder controls keep their
    // place in the toolbar during that window — removing them would reflow the
    // header on every navigation — but they are disabled, because until the
    // role arrives nobody knows whether this caller may organize anything.
    const roleKnown = accessRole !== null;
    const [createFolderAction, setCreateFolderAction] = useState<
        (() => void) | null
    >(null);
    const [folderBackAction, setFolderBackAction] = useState<
        (() => void) | null
    >(null);
    const [selectionActions, setSelectionActions] =
        useState<DocTableSelectionActions | null>(null);
    const [actionsOpen, setActionsOpen] = useState(false);
    const [directoryPagination, setDirectoryPagination] = useState<{
        projectId: string;
        limits: Record<string, number>;
    }>(() => ({
        projectId,
        limits: { root: PROJECT_DIRECTORY_PAGE_SIZE },
    }));

    useEffect(() => {
        if (!projectLoading) prefetchProjectSections();
    }, [projectLoading, prefetchProjectSections]);


    const documentLimitByLevel = useMemo(() => {
        const current =
            directoryPagination.projectId === projectId
                ? directoryPagination.limits
                : { root: PROJECT_DIRECTORY_PAGE_SIZE };
        return folderId && current[folderId] == null
            ? { ...current, [folderId]: PROJECT_DIRECTORY_PAGE_SIZE }
            : current;
    }, [directoryPagination, folderId, projectId]);
    const documents = useMemo(
        () => project?.documents ?? [],
        [project?.documents],
    );
    const documentsHasMoreByLevel = useMemo(() => {
        const counts: Record<string, number> = {};
        documents.forEach((document) => {
            const key = document.folder_id ?? "root";
            counts[key] = (counts[key] ?? 0) + 1;
        });
        return Object.fromEntries(
            Object.entries(documentLimitByLevel).map(([key, limit]) => [
                key,
                (counts[key] ?? 0) > limit,
            ]),
        );
    }, [documentLimitByLevel, documents]);

    const handleExpandFolder = useCallback(
        (nextFolderId: string) => {
            setDirectoryPagination((current) => {
                const limits =
                    current.projectId === projectId
                        ? current.limits
                        : { root: PROJECT_DIRECTORY_PAGE_SIZE };
                if (limits[nextFolderId] != null) {
                    return current.projectId === projectId
                        ? current
                        : { projectId, limits };
                }
                return {
                    projectId,
                    limits: {
                        ...limits,
                        [nextFolderId]: PROJECT_DIRECTORY_PAGE_SIZE,
                    },
                };
            });
        },
        [projectId],
    );

    const handleLoadMoreDocuments = useCallback(
        (parentId: string | null) => {
            const key = parentId ?? "root";
            setDirectoryPagination((current) => {
                const limits =
                    current.projectId === projectId
                        ? current.limits
                        : { root: PROJECT_DIRECTORY_PAGE_SIZE };
                return {
                    projectId,
                    limits: {
                        ...limits,
                        [key]:
                            (limits[key] ?? PROJECT_DIRECTORY_PAGE_SIZE) +
                            PROJECT_DIRECTORY_PAGE_SIZE,
                    },
                };
            });
        },
        [projectId],
    );
    const setDocuments = useCallback(
        (update: SetStateAction<Document[]>) => {
            setProject((prev) => {
                if (!prev) return prev;
                const nextDocuments =
                    typeof update === "function"
                        ? update(prev.documents ?? [])
                        : update;
                return { ...prev, documents: nextDocuments };
            });
        },
        [setProject],
    );

    const refreshCollection = useCallback(async () => {
        const updated = await getProject(projectId);
        setProject(updated);
        setFolders(updated.folders ?? []);
    }, [projectId, setFolders, setProject]);
    const operations = useMemo(
        () => ({
            uploadDocument: (file: File, targetFolderId?: string | null) =>
                uploadProjectDocument(projectId, file, targetFolderId),
            uploadDocuments: (
                files: Array<{
                    file: File;
                    folderId: string | null;
                    clientId: string;
                }>,
                options?: Parameters<typeof uploadProjectDocuments>[2],
            ) =>
                uploadProjectDocuments(
                    projectId,
                    files.map(({ file, folderId, clientId }) => ({
                        file,
                        folderId,
                        clientId,
                    })),
                    options,
                ),
            refreshCollection,
            createFolder: (name: string, parentFolderId?: string | null) =>
                createProjectFolder(projectId, name, parentFolderId),
            resolveFolderPath: (
                segments: string[],
                baseFolderId: string | null,
                conflictResolution?: "error" | "reuse" | "rename",
            ) =>
                resolveProjectFolderPath(
                    projectId,
                    segments,
                    baseFolderId,
                    conflictResolution,
                ),
            renameFolder: (folderId: string, name: string) =>
                renameProjectFolder(projectId, folderId, name),
            deleteFolder: (folderId: string) =>
                deleteProjectFolder(projectId, folderId),
            moveFolder: (folderId: string, parentFolderId: string | null) =>
                moveSubfolderToFolder(projectId, folderId, parentFolderId),
            moveDocument: (documentId: string, folderId: string | null) =>
                moveDocumentToFolder(projectId, documentId, folderId),
            renameDocument: (documentId: string, filename: string) =>
                renameProjectDocument(projectId, documentId, filename),
        }),
        [projectId, refreshCollection],
    );

    const handleCreateFolderActionChange = useCallback(
        (action: (() => void) | null) => {
            setCreateFolderAction(() => action);
        },
        [],
    );
    const handleSavedFilesActionChange = useCallback(
        (action: (() => void) | null) => {
            setDocumentUploadHeaderAction("savedFiles", action);
        },
        [setDocumentUploadHeaderAction],
    );
    const handleUploadFilesActionChange = useCallback(
        (action: (() => void) | null) => {
            setDocumentUploadHeaderAction("uploadFiles", action);
        },
        [setDocumentUploadHeaderAction],
    );
    const handleUploadFolderActionChange = useCallback(
        (action: (() => void) | null) => {
            setDocumentUploadHeaderAction("uploadFolder", action);
        },
        [setDocumentUploadHeaderAction],
    );
    const [gmailImportOpen, setGmailImportOpen] = useState(false);
    const canAddDocuments = roleKnown && canDo("content.edit");
    const projectWorkspace = project?.org_id ?? "personal";
    // Drive: Google's Picker grants Mike exactly the picked files; the server
    // then copies them in. The copy is a snapshot of the file as picked.
    const importFromDrive = useCallback(async () => {
        try {
            const picked = await openGoogleDrivePicker(
                await createGoogleDrivePickerSession(projectWorkspace),
            );
            if (picked.length === 0) return;
            await importGoogleDriveFiles(
                projectId,
                folderId,
                picked.map((file) => file.id),
            );
            await refreshCollection();
        } catch (error) {
            notifyError(error, { action: "import from Google Drive" });
        }
    }, [folderId, projectId, projectWorkspace, refreshCollection]);
    useEffect(() => {
        setDocumentUploadHeaderAction(
            "gmailImport",
            canAddDocuments ? () => setGmailImportOpen(true) : null,
        );
        setDocumentUploadHeaderAction(
            "driveImport",
            canAddDocuments ? () => void importFromDrive() : null,
        );
        return () => {
            setDocumentUploadHeaderAction("gmailImport", null);
            setDocumentUploadHeaderAction("driveImport", null);
        };
    }, [canAddDocuments, importFromDrive, setDocumentUploadHeaderAction]);
    const handleFolderBackActionChange = useCallback(
        (action: (() => void) | null) => {
            setFolderBackAction(() => action);
        },
        [],
    );
    const handleFolderViewChange = useCallback(
        (path: DocTableFolderBreadcrumb[]) => {
            setDocumentFolderBreadcrumbs(
                path.map((folder) => ({
                    label: folder.name,
                    onClick: folder.onClick,
                })),
            );
        },
        [setDocumentFolderBreadcrumbs],
    );
    const handleFolderViewIdChange = useCallback(
        (nextFolderId: string | null) => {
            const nextPath = nextFolderId
                ? `/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(nextFolderId)}`
                : `/projects/${encodeURIComponent(projectId)}`;
            router.push(nextPath, {
                scroll: false,
            });
        },
        [projectId, router],
    );
    const handleSelectionActionsChange = useCallback(
        (actions: DocTableSelectionActions | null) => {
            setSelectionActions(actions);
        },
        [],
    );

    const toolbarActions = (
        <div className="flex items-center gap-1.5">
            {selectionActions && (
                <SelectionActionsMenu
                    open={actionsOpen}
                    onOpenChange={setActionsOpen}
                    renderItems={selectionActions.renderMenuItems}
                />
            )}
            {(!roleKnown || canDo("docs.organize")) && (
                <TabPillButtonUI
                    onClick={createFolderAction ?? undefined}
                    disabled={
                        !roleKnown || !createFolderAction || projectLoading
                    }
                >
                    <FolderPlus className="h-3.5 w-3.5" />
                    <span className="md:max-lg:sr-only">New folder</span>
                </TabPillButtonUI>
            )}
            {/* On a phone the page header has the upload menu. */}
            <div className="max-md:hidden">
                <DocumentUploadMenu
                    toolbar
                    label="Upload files"
                    onSavedFiles={documentUploadActions.savedFiles}
                    onUploadFiles={documentUploadActions.uploadFiles}
                    onUploadFolder={documentUploadActions.uploadFolder}
                    onGmailImport={documentUploadActions.gmailImport}
                    onDriveImport={documentUploadActions.driveImport}
                />
            </div>
        </div>
    );

    if (!projectLoading && !project) {
        return (
            <div className="flex h-full items-center justify-center">
                <p className="text-gray-400">Project not found</p>
            </div>
        );
    }

    return (
        <>
            <ProjectSectionToolbar
                backAction={folderBackAction}
                actions={toolbarActions}
            />
            <DocTable
                showCreator
                compactColumns
                scopeKey={projectId}
                documents={documents}
                setDocuments={setDocuments}
                folders={folders}
                setFolders={
                    setFolders as Dispatch<SetStateAction<DocTableFolder[]>>
                }
                loading={projectLoading}
                search={search}
                operations={operations}
                emptyStateTitle="Documents"
                onAddDocumentsActionChange={
                    canDo("content.edit")
                        ? handleSavedFilesActionChange
                        : undefined
                }
                onUploadFilesActionChange={
                    canDo("content.edit")
                        ? handleUploadFilesActionChange
                        : undefined
                }
                // Uploading a folder is the same content.edit write as
                // uploading files — one native picker further in. Left
                // ungated, a viewer chose a folder from disk and only then
                // met the failure, halfway through an upload session they
                // were never allowed to open.
                onUploadFolderActionChange={
                    canDo("content.edit")
                        ? handleUploadFolderActionChange
                        : undefined
                }
                onCreateFolderActionChange={handleCreateFolderActionChange}
                onFolderViewBackActionChange={handleFolderBackActionChange}
                onFolderViewChange={handleFolderViewChange}
                folderViewId={folderId}
                onFolderViewIdChange={handleFolderViewIdChange}
                onSelectionActionsChange={handleSelectionActionsChange}
                onExpandFolder={handleExpandFolder}
                documentLimitByLevel={documentLimitByLevel}
                documentsHasMoreByLevel={documentsHasMoreByLevel}
                loadingMoreDocumentsByLevel={{}}
                onLoadMoreDocuments={handleLoadMoreDocuments}
                autoLoadOnScroll
                enableHeaderFilters
                defaultSort={
                    folderId
                        ? { key: "updated", direction: "desc" }
                        : { key: "name", direction: "asc" }
                }
                renderAddDocumentsModal={(open, onClose, onSelect) =>
                    project ? (
                        <AddDocumentsModal
                            open={open}
                            onClose={onClose}
                            onSelect={onSelect}
                            breadcrumb={[
                                "Projects",
                                project.name +
                                    (project.cm_number
                                        ? ` (${project.cm_number})`
                                        : ""),
                                "Add Documents",
                            ]}
                            projectId={projectId}
                        />
                    ) : null
                }
                onOwnerOnlyAction={setOwnerOnlyAction}
                onAddToAgent={(ids) => workspace.createChat(ids)}
                // A project file is edited in the workspace, beside the
                // assistant, where every edit is saved as it is made.
                onEditDocument={(doc, mode) => {
                    chooseDocxSaveTarget(doc, mode);
                    router.push(
                        `/projects/${projectId}/assistant/chat?ide=1&open=${encodeURIComponent(doc.id)}`,
                    );
                }}
                onAddToReview={(ids) => workspace.openNewReview(ids)}
                canDo={canDo}
            />
            <GmailImportModal
                open={gmailImportOpen}
                onClose={() => setGmailImportOpen(false)}
                projectId={projectId}
                folderId={folderId}
                // The emails are stored by the upload worker; refreshing shows
                // them processing, and the list's own polling follows them.
                onImported={() => void refreshCollection()}
            />
        </>
    );
}
