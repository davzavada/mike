"use client";

import {
    createContext,
    useContext,
    type ComponentProps,
    type ReactElement,
} from "react";
import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import {
    LIQUID_GLASS_FLAT_CLASS,
    LIQUID_GLASS_HOVER_CLASS,
    LIQUID_GLASS_SELECTED_CLASS,
    LIQUID_GLASS_SUBTLE_CLASS,
} from "./LiquidGlassUI";

export type TabPillSurface = "subtle" | "flat" | "raised";

/**
 * The surface for every tab pill inside it that does not name its own: a
 * table toolbar makes its pills, and those its actions render, raised.
 */
export const TabPillSurfaceContext = createContext<TabPillSurface | undefined>(
    undefined,
);

export type TabPillButtonUIProps = ComponentProps<"button"> & {
    active?: boolean;
    /**
     * "flat" suits tabs inside a flat panel; the active tab shows by its
     * text. "raised" is a white pill lifted off a panel, like the page
     * header's buttons; the active tab lies flat with the grey selected fill.
     */
    surface?: TabPillSurface;
};

const SURFACE_CLASS: Record<TabPillSurface, string> = {
    subtle: LIQUID_GLASS_SUBTLE_CLASS,
    flat: LIQUID_GLASS_FLAT_CLASS,
    raised: "rounded-full border px-3",
};

const INACTIVE_CLASS: Record<TabPillSurface, string> = {
    subtle: "text-gray-500 hover:text-gray-900",
    flat: "text-gray-500 hover:text-gray-900",
    raised: "border-border bg-card text-gray-700 shadow-xs hover:text-gray-900",
};

const ACTIVE_CLASS: Record<TabPillSurface, string> = {
    subtle: "bg-card text-foreground",
    flat: "text-gray-900",
    raised: `${LIQUID_GLASS_SELECTED_CLASS} border-transparent text-gray-900`,
};

/** Canonical tab-style pill shared by the web app and Word add-in. */
export function TabPillButtonUI({
    active,
    surface: surfaceProp,
    type = "button",
    className,
    ...props
}: TabPillButtonUIProps): ReactElement {
    const surfaceFromContext = useContext(TabPillSurfaceContext);
    const surface = surfaceProp ?? surfaceFromContext ?? "subtle";
    const stateClass =
        active === true
            ? ACTIVE_CLASS[surface]
            : `${LIQUID_GLASS_HOVER_CLASS} ${INACTIVE_CLASS[surface]}`;

    return (
        <button
            data-slot="tab-pill-button"
            data-surface={surface}
            type={type}
            aria-pressed={active}
            className={twMerge(
                clsx(
                    `inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium ${SURFACE_CLASS[surface]} transition-all active:scale-[0.98] focus-visible:outline-solid focus-visible:ring-2 focus-visible:ring-blue-500/40 focus-visible:ring-offset-2 disabled:cursor-default disabled:opacity-40 disabled:active:scale-100`,
                    stateClass,
                    className,
                ),
            )}
            {...props}
        />
    );
}
