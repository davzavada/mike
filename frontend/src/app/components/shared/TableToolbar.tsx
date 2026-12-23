"use client";

import React, { useEffect, useRef, useSyncExternalStore } from "react";
import { Settings2 } from "lucide-react";
import { cn } from "@/app/lib/utils";
import {
    TabPillButtonUI,
    TabPillSurfaceContext,
    Dropdown,
    DropdownContent,
    DropdownTrigger,
    LIQUID_GLASS_HOVER_CLASS,
    LIQUID_GLASS_SELECTED_CLASS,
} from "@mike/ui";
import { SearchBar } from "@/app/components/ui/search-bar";

const DESKTOP_QUERY = "(min-width: 768px)";
// Room left beside the active tab, so the next one peeks in.
const ACTIVE_TAB_MARGIN = 24;

function subscribeToDesktopQuery(onStoreChange: () => void) {
    if (typeof window === "undefined") return () => {};
    const query = window.matchMedia(DESKTOP_QUERY);
    query.addEventListener("change", onStoreChange);
    return () => query.removeEventListener("change", onStoreChange);
}

function getDesktopSnapshot() {
    if (typeof window === "undefined") return true;
    return window.matchMedia(DESKTOP_QUERY).matches;
}

function getDesktopServerSnapshot() {
    return true;
}

interface ToolbarItem<T extends string> {
    id: T;
    label: string;
}

interface Props<T extends string> {
    items?: ToolbarItem<T>[];
    active?: T;
    onChange?: (id: T) => void;
    /** Optional content rendered on the left before any tab items */
    leading?: React.ReactNode;
    /**
     * The page's search box, between the tabs and the actions from md up.
     * On a phone the page header's search button stands for it.
     */
    search?: {
        value: string;
        onChange: (value: string) => void;
        placeholder?: string;
    };
    /** Optional content rendered on the right side of the toolbar */
    actions?: React.ReactNode;
    /**
     * Overrides for the toolbar row, such as dropping its page gutters when
     * it sits inside a section that already has its own.
     */
    className?: string;
}

export function TableToolbar<T extends string>({
    items = [],
    active,
    onChange,
    leading,
    search,
    actions,
    className,
}: Props<T>) {
    const hasItems = items.length > 0;
    const stripRef = useRef<HTMLDivElement>(null);

    // On a phone the strip scrolls: bring the active tab inside it, so a tab
    // opened from a link is not left beyond the edge. Only the strip moves;
    // scrollIntoView would also scroll the page.
    useEffect(() => {
        const strip = stripRef.current;
        if (!strip || active === undefined) return;
        const pill = [...strip.querySelectorAll<HTMLElement>("[data-toolbar-tab]")]
            .find((element) => element.dataset.toolbarTab === active);
        if (!pill) return;
        const frame = strip.getBoundingClientRect();
        const box = pill.getBoundingClientRect();
        if (box.left < frame.left) {
            strip.scrollLeft -= frame.left - box.left + ACTIVE_TAB_MARGIN;
        } else if (box.right > frame.right) {
            strip.scrollLeft += box.right - frame.right + ACTIVE_TAB_MARGIN;
        }
    }, [active]);
    const isDesktop = useSyncExternalStore(
        subscribeToDesktopQuery,
        getDesktopSnapshot,
        getDesktopServerSnapshot,
    );

    return (
        // Its pills, and those its actions render, are white and raised off
        // the panel; the active one is filled grey instead.
        <TabPillSurfaceContext.Provider value="raised">
            <div
                className={cn(
                    // The first pill's left end lines up with the page
                    // title, 16px in and 24px from md up.
                    "mx-4 mb-2 flex h-10 items-center gap-3 md:ml-6 md:mr-5",
                    className,
                )}
            >
                {(leading || hasItems) && (
                    // On a phone four tabs do not fit: they scroll sideways
                    // there, each on one line. From md up nothing is
                    // clipped, so a menu or a focus ring can reach outside.
                    <div
                        ref={stripRef}
                        className={cn(
                            "-my-2 flex min-w-0 flex-1 items-center gap-1.5 py-2 max-md:-mx-1 max-md:overflow-x-auto max-md:px-1 max-md:[scrollbar-width:none] max-md:[-ms-overflow-style:none] max-md:[&::-webkit-scrollbar]:hidden",
                            // The search box gives way before the tabs do.
                            search && "md:flex-none",
                        )}
                    >
                        {leading}
                        {items.map((item) => (
                            <TabPillButtonUI
                                key={item.id}
                                active={active === item.id}
                                data-toolbar-tab={item.id}
                                className="shrink-0 whitespace-nowrap"
                                onClick={() => onChange?.(item.id)}
                            >
                                {item.label}
                            </TabPillButtonUI>
                        ))}
                    </div>
                )}
                {search && isDesktop && (
                    <SearchBar
                        value={search.value}
                        onValueChange={search.onChange}
                        placeholder={search.placeholder ?? "Search…"}
                        size="sm"
                        className={`ml-auto h-7 min-w-24 max-w-[420px] flex-1 rounded-full border-transparent px-3 shadow-none ${LIQUID_GLASS_SELECTED_CLASS}`}
                        inputClassName="text-[13px]"
                    />
                )}
                {actions && isDesktop && (
                    <div className={cn(!search && "ml-auto", "flex shrink-0 items-center gap-2 [&_[data-slot=tab-pill-button]:not([data-icon-position=right]):has(svg)]:pl-2 [&_[data-slot=tab-pill-button]:not([data-icon-position=right]):has(img)]:pl-2")}>
                        {actions}
                    </div>
                )}
                {actions && !isDesktop && (
                    <Dropdown>
                        <DropdownTrigger asChild>
                            <button
                                type="button"
                                title="Toolbar actions"
                                aria-label="Toolbar actions"
                                className={`ml-auto inline-flex h-7 w-7 items-center justify-center rounded-full text-gray-700 ${LIQUID_GLASS_HOVER_CLASS} transition-colors hover:text-gray-900 active:scale-[0.98]`}
                            >
                                <Settings2 className="h-3.5 w-3.5" />
                            </button>
                        </DropdownTrigger>
                        <DropdownContent
                            align="end"
                            className="min-w-40 p-1"
                        >
                            <div className="flex flex-col gap-1 [&_.hidden]:inline [&>div]:flex [&>div]:flex-col [&>div]:items-stretch [&>div]:gap-1 [&_button]:h-auto [&_button]:w-full [&_button]:justify-start [&_button]:rounded-lg [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-3 [&_button[data-icon-position=right]]:pr-2 [&_button]:py-2 [&_button]:text-left [&_button]:text-xs [&_button]:font-medium [&_button]:text-gray-700 [&_button]:shadow-none [&_button]:backdrop-blur-none [&_button]:transition-colors [&_button:not([data-icon-position=right]):has(svg)]:pl-2 [&_button:not([data-icon-position=right]):has(img)]:pl-2 [&_button]:active:scale-100 [&_button:hover]:bg-app-surface-hover [&_button:disabled]:opacity-40">
                                {actions}
                            </div>
                        </DropdownContent>
                    </Dropdown>
                )}
            </div>
        </TabPillSurfaceContext.Provider>
    );
}
