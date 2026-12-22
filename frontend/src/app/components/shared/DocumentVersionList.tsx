"use client";

import { Loader2 } from "lucide-react";
import { RowActions } from "@/app/components/shared/RowActions";
import {
    LIQUID_GLASS_HOVER_CLASS,
    LIQUID_GLASS_SELECTED_CLASS,
} from "@/app/components/ui/liquid-surface";
import type { DocumentVersion } from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";

const ROW_CLASS = "flex items-center gap-2 rounded-lg px-2 py-1.5";

/**
 * A document's versions, latest first, as plain rows: the row shows that
 * version, its menu downloads, replaces or deletes it. A file name is only
 * named where it differs from the latest version's.
 */
export function DocumentVersionList({
    versions,
    loading,
    skeletonCount,
    uploading,
    selectedId,
    currentId,
    locked,
    busyId,
    canDelete,
    onSelect,
    onDownload,
    onReplace,
    onDelete,
}: {
    /** Latest first. */
    versions: DocumentVersion[];
    loading: boolean;
    skeletonCount: number;
    /** A new version is on its way: its row is held at the top. */
    uploading: boolean;
    selectedId: string | null;
    currentId: string | null;
    locked: boolean;
    /** The version being replaced or deleted; the others wait for it. */
    busyId: string | null;
    /** False disables Delete: the only version cannot be deleted. */
    canDelete: boolean;
    onSelect: (version: DocumentVersion) => void;
    onDownload: (version: DocumentVersion) => void;
    onReplace: (version: DocumentVersion) => void;
    onDelete: (version: DocumentVersion) => void;
}) {
    if (loading && versions.length === 0) {
        return (
            <div className="space-y-0.5">
                {Array.from({ length: skeletonCount }, (_, index) => (
                    <VersionRowSkeleton key={index} />
                ))}
            </div>
        );
    }
    if (versions.length === 0) {
        return (
            <p className="px-2 text-xs text-gray-500">No version history.</p>
        );
    }
    const latestFilename = versionFilenameFor(versions[0]);
    // With a single version there is nothing to tell apart.
    const several = versions.length > 1;
    return (
        <ul className="space-y-0.5">
            {uploading && (
                <li>
                    <VersionRowSkeleton />
                </li>
            )}
            {versions.map((version) => {
                const title = versionTitleFor(version);
                const filename = versionFilenameFor(version);
                const selected = several && version.id === selectedId;
                return (
                    <li
                        key={version.id}
                        className={cn(
                            ROW_CLASS,
                            "relative transition-colors",
                            selected
                                ? LIQUID_GLASS_SELECTED_CLASS
                                : several && LIQUID_GLASS_HOVER_CLASS,
                        )}
                    >
                        <button
                            type="button"
                            onClick={() => onSelect(version)}
                            aria-current={selected || undefined}
                            // The whole row is the target, menu aside.
                            className="min-w-0 flex-1 text-left outline-none before:absolute before:inset-0 before:rounded-lg focus-visible:before:ring-2 focus-visible:before:ring-blue-500/40 focus-visible:before:ring-inset"
                        >
                            <span className="flex items-baseline gap-2 text-xs">
                                <span className="font-medium text-gray-900">
                                    {title}
                                </span>
                                {several && version.id === currentId && (
                                    <span className="text-gray-500">
                                        Current
                                    </span>
                                )}
                            </span>
                            <span className="block text-xs text-gray-500">
                                {formatVersionDate(version.created_at)}
                            </span>
                            {filename !== latestFilename && (
                                <span className="block text-xs break-words text-gray-500">
                                    {filename}
                                </span>
                            )}
                        </button>
                        <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
                            {busyId === version.id ? (
                                <Loader2
                                    aria-hidden="true"
                                    className="h-3.5 w-3.5 animate-spin text-gray-500"
                                />
                            ) : (
                                <RowActions
                                    ariaLabel={`Actions for ${title}`}
                                    locked={locked || busyId != null}
                                    onDownload={() => onDownload(version)}
                                    onUploadNewVersion={() =>
                                        onReplace(version)
                                    }
                                    uploadNewVersionLabel="Replace version file"
                                    onDelete={() => onDelete(version)}
                                    deleteLabel="Delete version"
                                    deleteDisabled={!canDelete}
                                />
                            )}
                        </span>
                    </li>
                );
            })}
        </ul>
    );
}

function VersionRowSkeleton() {
    return (
        <div className={cn(ROW_CLASS, "animate-pulse")}>
            <div className="min-w-0 flex-1">
                <div className="flex h-4 items-center">
                    <div className="h-3 w-16 rounded-full bg-gray-200" />
                </div>
                <div className="flex h-4 items-center">
                    <div className="h-2.5 w-28 rounded-full bg-gray-200" />
                </div>
            </div>
        </div>
    );
}

export function versionTitleFor(version: DocumentVersion | null) {
    if (!version) return "this version";
    if (
        typeof version.version_number === "number" &&
        version.version_number >= 1
    ) {
        return `Version ${version.version_number}`;
    }
    return "Version";
}

export function versionFilenameFor(version: DocumentVersion) {
    if (version.filename?.trim()) return version.filename.trim();
    return version.source === "upload" ? "Original" : "—";
}

export function formatVersionDate(iso: string | null | undefined) {
    if (!iso) return "—";
    return new Date(iso).toLocaleString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}
