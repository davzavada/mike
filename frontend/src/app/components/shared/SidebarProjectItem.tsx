"use client";

import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import {
    ChatSkeuoIcon,
    LibrarySkeuoIcon,
    TabularReviewSkeuoIcon,
} from "@/app/components/shared/AppSidebarSkeuoIcons";
import { ProjectSvgIcon } from "@/app/components/shared/FolderSvgIcon";
import type {
    Chat,
    Project,
    TabularReview,
} from "@/app/components/shared/types";
import { listProjectChats, listTabularReviews } from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";
import {
    LIQUID_GLASS_HOVER_CLASS,
    LIQUID_GLASS_SELECTED_CLASS,
} from "@/app/components/ui/liquid-surface";
import { sortByNewest } from "@/app/lib/sortByNewest";

/**
 * How many of a section's chats or reviews an expanded project shows, and how
 * many more each "See more" adds.
 */
export const PROJECT_RECENT_ITEM_PAGE_SIZE = 3;

/** Tabular reviews fetched per request. */
const REVIEW_PAGE_SIZE = 10;

export type ProjectRecentItem = {
    kind: "chat" | "review";
    id: string;
    title: string;
    href: string;
    /** ISO timestamp of the item's latest activity. */
    activityAt: string;
};

/** A project's chats as sidebar rows, newest activity first. */
export function projectChatItems(
    projectId: string,
    chats: Chat[],
): ProjectRecentItem[] {
    return sortByNewest(
        chats.map(
            (chat): ProjectRecentItem => ({
                kind: "chat",
                id: chat.id,
                title: chat.title?.trim() || "Untitled chat",
                href: `/projects/${projectId}/assistant/chat/${chat.id}`,
                activityAt: chat.updated_at ?? chat.created_at,
            }),
        ),
        (item) => Date.parse(item.activityAt),
    );
}

/** A project's tabular reviews as sidebar rows, newest activity first. */
export function projectReviewItems(
    projectId: string,
    reviews: TabularReview[],
): ProjectRecentItem[] {
    return sortByNewest(
        reviews.map(
            (review): ProjectRecentItem => ({
                kind: "review",
                id: review.id,
                title: review.title?.trim() || "Untitled review",
                href: `/projects/${projectId}/tabular-reviews/${review.id}`,
                activityAt: review.updated_at ?? review.created_at,
            }),
        ),
        (item) => Date.parse(item.activityAt),
    );
}

type ProjectItemsData = {
    chats: Chat[];
    reviews: TabularReview[];
    hasMoreReviews: boolean;
    /** Each request fails on its own; the other section is still shown. */
    chatsFailed: boolean;
    reviewsFailed: boolean;
};

// Survives the sidebar remounting, so reopening a project shows its last
// lists immediately while they refresh.
const projectItemsCache = new Map<string, ProjectItemsData>();

// The project chat endpoint returns every chat; reviews come in pages
// ordered by their last update.
async function fetchReviewPage(
    projectId: string,
    offset: number,
    limit: number,
    signal?: AbortSignal,
) {
    const page = await listTabularReviews(projectId, {
        offset,
        limit: limit + 1,
        sortKey: "updated",
        sortDirection: "desc",
        signal,
    });
    return { reviews: page.slice(0, limit), hasMore: page.length > limit };
}

async function loadProjectItems(
    projectId: string,
    reviewCount: number,
    signal: AbortSignal,
): Promise<ProjectItemsData> {
    const [chats, reviews] = await Promise.allSettled([
        listProjectChats(projectId),
        // A refresh keeps however many reviews "See more" had already loaded.
        fetchReviewPage(projectId, 0, Math.max(REVIEW_PAGE_SIZE, reviewCount), signal),
    ]);
    if (chats.status === "rejected" && reviews.status === "rejected") {
        throw chats.reason;
    }
    return {
        chats: chats.status === "fulfilled" ? chats.value : [],
        reviews: reviews.status === "fulfilled" ? reviews.value.reviews : [],
        hasMoreReviews:
            reviews.status === "fulfilled" && reviews.value.hasMore,
        chatsFailed: chats.status === "rejected",
        reviewsFailed: reviews.status === "rejected",
    };
}

type IconComponent = ComponentType<{ className?: string }>;

// Every row shares the project row's pl-1.5, 16px boxes and gap-2. A section
// row leaves the first box empty, so its icon starts where the project name
// does; an item row puts a dot in the second box, under the section icon, so
// its title starts where the section name does.
const ROW_CLASS =
    "flex h-7 w-full items-center gap-2 rounded-md pl-1.5 pr-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500/40";

const emptyBox = (
    <span aria-hidden="true" className="h-4 w-4 shrink-0" />
);

const dotBox = (
    <span
        aria-hidden="true"
        className="flex h-4 w-4 shrink-0 items-center justify-center"
    >
        <span className="h-1 w-1 rounded-full bg-gray-400" />
    </span>
);

function rowStateClass(active: boolean, idleText: string) {
    return active
        ? `${LIQUID_GLASS_SELECTED_CLASS} text-gray-900`
        : `${idleText} ${LIQUID_GLASS_HOVER_CLASS}`;
}

function SectionLink({
    href,
    label,
    icon: Icon,
    active,
}: {
    href: string;
    label: string;
    icon: IconComponent;
    active: boolean;
}) {
    return (
        <Link
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(ROW_CLASS, rowStateClass(active, "text-gray-700"))}
        >
            {emptyBox}
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                <Icon className="h-3.5 w-3.5" />
            </span>
            <span className="min-w-0 flex-1 truncate">{label}</span>
        </Link>
    );
}

function SkeletonItemRow({ width }: { width: number }) {
    return (
        <li aria-hidden="true" className="flex h-7 items-center gap-2 pl-1.5 pr-1.5">
            {emptyBox}
            {dotBox}
            <span
                className="h-2.5 animate-pulse rounded bg-gray-200"
                style={{ width: `${width}%` }}
            />
        </li>
    );
}

interface Props {
    project: Project;
    pathname: string;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    onOpenProject: () => void;
}

export function SidebarProjectItem({
    project,
    pathname,
    expanded,
    onExpandedChange,
    onOpenProject,
}: Props) {
    const projectPath = `/projects/${project.id}`;
    const chatsPath = `${projectPath}/assistant`;
    const reviewsPath = `${projectPath}/tabular-reviews`;
    const isActive =
        pathname === projectPath || pathname.startsWith(`${projectPath}/`);
    const [data, setData] = useState<ProjectItemsData | null>(
        () => projectItemsCache.get(project.id) ?? null,
    );
    const [loadError, setLoadError] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const [visibleChats, setVisibleChats] = useState(
        PROJECT_RECENT_ITEM_PAGE_SIZE,
    );
    const [visibleReviews, setVisibleReviews] = useState(
        PROJECT_RECENT_ITEM_PAGE_SIZE,
    );
    const [loadingMoreReviews, setLoadingMoreReviews] = useState(false);
    const reviewCountRef = useRef(data?.reviews.length ?? 0);
    reviewCountRef.current = data?.reviews.length ?? 0;
    // Navigating inside the active project (a new chat, a new review)
    // refreshes its lists; other projects keep what they loaded.
    const refreshKey = isActive ? pathname : "";

    useEffect(() => {
        if (!expanded) return;
        const controller = new AbortController();
        loadProjectItems(project.id, reviewCountRef.current, controller.signal)
            .then((next) => {
                if (controller.signal.aborted) return;
                projectItemsCache.set(project.id, next);
                setData(next);
                setLoadError(false);
            })
            .catch(() => {
                if (!controller.signal.aborted) setLoadError(true);
            });
        return () => controller.abort();
    }, [expanded, project.id, refreshKey, reloadKey]);

    // Re-sorted only when the loaded lists change, not on every render
    // (a pathname change re-renders every project in the sidebar).
    const chatItems = useMemo(
        () => (data ? projectChatItems(project.id, data.chats) : null),
        [data, project.id],
    );
    const reviewItems = useMemo(
        () => (data ? projectReviewItems(project.id, data.reviews) : null),
        [data, project.id],
    );

    const seeMoreReviews = async () => {
        if (!data || loadingMoreReviews) return;
        const nextCount = visibleReviews + PROJECT_RECENT_ITEM_PAGE_SIZE;
        if (nextCount > data.reviews.length && data.hasMoreReviews) {
            setLoadingMoreReviews(true);
            // The page's offset comes from this list. If a refresh has
            // replaced it by the time the page lands (or had already landed
            // but not yet re-rendered when this click ran), the offsets no
            // longer line up, so the page is dropped. The refreshed list
            // keeps its own hasMoreReviews and the next click fetches again.
            const requestedFrom = data;
            try {
                const page = await fetchReviewPage(
                    project.id,
                    data.reviews.length,
                    REVIEW_PAGE_SIZE,
                );
                setData((current) => {
                    if (!current || current !== requestedFrom) return current;
                    const seen = new Set(
                        current.reviews.map((review) => review.id),
                    );
                    const next = {
                        ...current,
                        reviews: [
                            ...current.reviews,
                            ...page.reviews.filter(
                                (review) => !seen.has(review.id),
                            ),
                        ],
                        hasMoreReviews: page.hasMore,
                    };
                    projectItemsCache.set(project.id, next);
                    return next;
                });
            } catch {
                // Show what has loaded; the next "See more" retries.
            } finally {
                setLoadingMoreReviews(false);
            }
        }
        setVisibleReviews(nextCount);
    };

    const retry = () => {
        setLoadError(false);
        setReloadKey((key) => key + 1);
    };

    const retryRow = (message: string) => (
        <li className="flex min-h-7 flex-wrap items-center gap-x-2 pl-1.5 pr-1.5 text-xs text-gray-500">
            {emptyBox}
            {emptyBox}
            <span role="alert">{message}</span>
            <button
                type="button"
                onClick={retry}
                className="font-medium text-gray-700 hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40"
            >
                Retry
            </button>
        </li>
    );

    const seeMoreRow = (
        onClick: () => void,
        controls: string,
        loading = false,
    ) => (
        <li>
            <button
                type="button"
                onClick={onClick}
                disabled={loading}
                aria-controls={controls}
                className={cn(
                    ROW_CLASS,
                    "text-left text-gray-500 hover:text-gray-800 disabled:cursor-default",
                )}
            >
                {emptyBox}
                {emptyBox}
                <span>{loading ? "Loading..." : "See more"}</span>
            </button>
        </li>
    );

    // One section's items: a placeholder until the first load, a retry when
    // its own request failed and nothing is cached, and nothing at all when
    // the section is empty (its heading row already links to the full page).
    const sectionItems = ({
        listId,
        items,
        failed,
        visible,
        canSeeMore,
        onSeeMore,
        loadingMore,
    }: {
        listId: string;
        items: ProjectRecentItem[] | null;
        failed: boolean;
        visible: number;
        canSeeMore: boolean;
        onSeeMore: () => void;
        loadingMore?: boolean;
    }) => {
        if (items === null) {
            return (
                <ul id={listId} className="space-y-0.5">
                    {loadError ? (
                        retryRow("Could not load items.")
                    ) : (
                        <SkeletonItemRow width={55} />
                    )}
                </ul>
            );
        }
        if (failed && items.length === 0) {
            return (
                <ul id={listId} className="space-y-0.5">
                    {retryRow("Could not load items.")}
                </ul>
            );
        }
        if (items.length === 0) return null;
        return (
            <ul id={listId} className="space-y-0.5">
                {items.slice(0, visible).map((item) => {
                    const itemActive =
                        pathname === item.href ||
                        pathname.startsWith(`${item.href}/`);
                    return (
                        <li key={item.id}>
                            <Link
                                href={item.href}
                                title={item.title}
                                aria-label={`${item.kind === "chat" ? "Chat" : "Tabular review"}: ${item.title}`}
                                aria-current={itemActive ? "page" : undefined}
                                className={cn(
                                    ROW_CLASS,
                                    rowStateClass(itemActive, "text-gray-600"),
                                )}
                            >
                                {emptyBox}
                                {dotBox}
                                <span className="min-w-0 flex-1 truncate">
                                    {item.title}
                                </span>
                            </Link>
                        </li>
                    );
                })}
                {canSeeMore && seeMoreRow(onSeeMore, listId, loadingMore)}
            </ul>
        );
    };

    const sectionsId = `sidebar-project-sections-${project.id}`;
    const chatsListId = `sidebar-project-chats-${project.id}`;
    const reviewsListId = `sidebar-project-reviews-${project.id}`;
    const documentsActive =
        pathname === projectPath ||
        pathname.startsWith(`${projectPath}/folders/`);

    return (
        <div>
            <div
                className={cn(
                    "group flex h-7 w-full items-center rounded-md pr-1 text-xs transition-colors",
                    isActive
                        ? `${LIQUID_GLASS_SELECTED_CLASS} text-gray-900`
                        : `text-gray-700 ${LIQUID_GLASS_HOVER_CLASS}`,
                )}
            >
                <button
                    type="button"
                    onClick={onOpenProject}
                    title={project.name}
                    // The row owns the hover fill, so it draws the ring.
                    data-focus-fill
                    className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md py-1 pl-1.5 text-left outline-none"
                >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                        <ProjectSvgIcon
                            open={isActive}
                            className="h-3.5 w-3.5"
                        />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                        {project.name}
                    </span>
                </button>
                <button
                    type="button"
                    onClick={() => onExpandedChange(!expanded)}
                    aria-expanded={expanded}
                    aria-controls={expanded ? sectionsId : undefined}
                    aria-label={`${expanded ? "Hide" : "Show"} recent chats and reviews in ${project.name}`}
                    className={cn(
                        "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-gray-400 transition-opacity hover:text-gray-700 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40",
                        expanded || isActive
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100",
                    )}
                >
                    <ChevronRight
                        className={cn(
                            "h-3.5 w-3.5 transition-transform",
                            expanded && "rotate-90",
                        )}
                    />
                </button>
            </div>

            {expanded && (
                <ul id={sectionsId} className="mt-0.5 space-y-0.5">
                    <li>
                        <SectionLink
                            href={projectPath}
                            label="Documents"
                            icon={LibrarySkeuoIcon}
                            active={documentsActive}
                        />
                    </li>
                    <li className="space-y-0.5">
                        <SectionLink
                            href={chatsPath}
                            label="Chats"
                            icon={ChatSkeuoIcon}
                            active={pathname === chatsPath}
                        />
                        {sectionItems({
                            listId: chatsListId,
                            items: chatItems,
                            failed: !!data?.chatsFailed,
                            visible: visibleChats,
                            canSeeMore:
                                !!chatItems && chatItems.length > visibleChats,
                            onSeeMore: () =>
                                setVisibleChats(
                                    (count) =>
                                        count + PROJECT_RECENT_ITEM_PAGE_SIZE,
                                ),
                        })}
                    </li>
                    <li className="space-y-0.5">
                        <SectionLink
                            href={reviewsPath}
                            label="Tabular reviews"
                            icon={TabularReviewSkeuoIcon}
                            active={pathname === reviewsPath}
                        />
                        {sectionItems({
                            listId: reviewsListId,
                            items: reviewItems,
                            failed: !!data?.reviewsFailed,
                            visible: visibleReviews,
                            canSeeMore:
                                !!reviewItems &&
                                (reviewItems.length > visibleReviews ||
                                    !!data?.hasMoreReviews),
                            onSeeMore: () => void seeMoreReviews(),
                            loadingMore: loadingMoreReviews,
                        })}
                    </li>
                    {/* A refresh that failed keeps the lists it had. */}
                    {loadError && data !== null &&
                        retryRow("Could not refresh items.")}
                </ul>
            )}
        </div>
    );
}
