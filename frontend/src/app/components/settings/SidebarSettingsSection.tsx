"use client";

import { useSyncExternalStore } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { GlassCardUI, ToggleSwitchUI } from "@mike/ui";
import { SettingsHeading } from "@/app/components/settings/SettingsHeading";
import { SettingsRow } from "@/app/components/settings/SettingsRow";
import { SettingsSelectRow } from "@/app/components/settings/SettingsSelectRow";
import {
    SettingsDescription,
    SettingsLabel,
} from "@/app/components/settings/SettingsText";
import { LIQUID_GLASS_HOVER_CLASS } from "@/app/components/ui/liquid-surface";
import {
    DEFAULT_SIDEBAR_PREFERENCE,
    SIDEBAR_ITEM_LABELS,
    SIDEBAR_RECENT_COUNT_OPTIONS,
    withSidebarSectionFirst,
    type SidebarSectionId,
    getServerSidebarPreference,
    getSidebarPreference,
    saveSidebarPreference,
    subscribeSidebarPreference,
    withSidebarItemMoved,
    withSidebarItemVisible,
    type SidebarItemId,
} from "@/app/lib/sidebarPreference";
import { cn } from "@/app/lib/utils";

const MOVE_BUTTON_CLASS = cn(
    "flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:pointer-events-none disabled:opacity-30",
    LIQUID_GLASS_HOVER_CLASS,
);

function SidebarItemRow({
    id,
    first,
    last,
}: {
    id: SidebarItemId;
    first: boolean;
    last: boolean;
}) {
    const preference = useSyncExternalStore(
        subscribeSidebarPreference,
        getSidebarPreference,
        getServerSidebarPreference,
    );
    const label = SIDEBAR_ITEM_LABELS[id];
    const visible = !preference.hidden.includes(id);
    return (
        <div
            data-slot="sidebar-item-row"
            className="flex min-h-12 items-center gap-2 border-t border-gray-100 px-4 py-2 first:border-t-0"
        >
            <span
                className={cn(
                    "min-w-0 flex-1 text-sm",
                    visible ? "text-foreground" : "text-muted-foreground",
                )}
            >
                {label}
            </span>
            <button
                type="button"
                aria-label={`Move ${label} up`}
                disabled={first}
                onClick={() =>
                    saveSidebarPreference(withSidebarItemMoved(preference, id, -1))
                }
                className={MOVE_BUTTON_CLASS}
            >
                <ChevronUp aria-hidden="true" className="h-4 w-4" />
            </button>
            <button
                type="button"
                aria-label={`Move ${label} down`}
                disabled={last}
                onClick={() =>
                    saveSidebarPreference(withSidebarItemMoved(preference, id, 1))
                }
                className={MOVE_BUTTON_CLASS}
            >
                <ChevronDown aria-hidden="true" className="h-4 w-4" />
            </button>
            <ToggleSwitchUI
                className="ml-2"
                checked={visible}
                aria-label={`Show ${label}`}
                onCheckedChange={(checked) =>
                    saveSidebarPreference(
                        withSidebarItemVisible(preference, id, checked),
                    )
                }
            />
        </div>
    );
}

function countOptions(description: string) {
    return SIDEBAR_RECENT_COUNT_OPTIONS.map((count) => ({
        value: String(count),
        label: String(count),
        description,
    }));
}

const SHOW_FIRST_DESCRIPTION = "Choose whether projects or chats come first";
const SHOW_FIRST_OPTIONS = (["recent-projects", "history"] as const).map(
    (id) => ({
        value: id,
        label: SIDEBAR_ITEM_LABELS[id],
        description: SHOW_FIRST_DESCRIPTION,
    }),
);
const RECENT_PROJECT_OPTIONS = countOptions(
    "Number of recent projects to show",
);
const RECENT_CHAT_OPTIONS = countOptions("Number of recent chats to show");

/**
 * Settings → Appearance: which links and lists the left sidebar shows, and in
 * what order. A change applies at once and is saved to the account
 * (lib/sidebarPreference.ts, lib/accountUiPreferences.ts).
 */
export function SidebarSettingsSection() {
    const preference = useSyncExternalStore(
        subscribeSidebarPreference,
        getSidebarPreference,
        getServerSidebarPreference,
    );
    const isDefault =
        JSON.stringify(preference) ===
        JSON.stringify(DEFAULT_SIDEBAR_PREFERENCE);

    const group = (ids: SidebarItemId[]) =>
        ids.map((id, index) => (
            <SidebarItemRow
                key={id}
                id={id}
                first={index === 0}
                last={index === ids.length - 1}
            />
        ));

    return (
        <section className="space-y-3">
            <SettingsHeading id="sidebar">Sidebar</SettingsHeading>
            <GlassCardUI>
                <SettingsSelectRow
                    id="sidebar-show-first"
                    label="Show first"
                    options={SHOW_FIRST_OPTIONS}
                    value={preference.sections[0]}
                    onChange={(value) =>
                        saveSidebarPreference(
                            withSidebarSectionFirst(
                                preference,
                                value as SidebarSectionId,
                            ),
                        )
                    }
                />
                <SettingsSelectRow
                    id="sidebar-recent-projects"
                    label="Recent projects"
                    options={RECENT_PROJECT_OPTIONS}
                    value={String(preference.recentProjects)}
                    onChange={(value) =>
                        saveSidebarPreference({
                            ...preference,
                            recentProjects: Number(value),
                        })
                    }
                />
                <SettingsSelectRow
                    id="sidebar-recent-chats"
                    label="Recent chats"
                    options={RECENT_CHAT_OPTIONS}
                    value={String(preference.recentChats)}
                    onChange={(value) =>
                        saveSidebarPreference({
                            ...preference,
                            recentChats: Number(value),
                        })
                    }
                />
            </GlassCardUI>
            <GlassCardUI>
                <SettingsRow>
                    <div className="min-w-0 space-y-1">
                        <SettingsLabel>Customize the sidebar</SettingsLabel>
                        <SettingsDescription>
                            Choose which links and lists appear on the left and
                            in what order. Saved to your account.
                        </SettingsDescription>
                    </div>
                    <button
                        type="button"
                        disabled={isDefault}
                        onClick={() =>
                            saveSidebarPreference(DEFAULT_SIDEBAR_PREFERENCE)
                        }
                        className="h-8 shrink-0 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground shadow-xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:pointer-events-none disabled:opacity-50"
                    >
                        Reset
                    </button>
                </SettingsRow>
            </GlassCardUI>
            <p className="px-1 text-xs font-medium text-muted-foreground">
                Links
            </p>
            <GlassCardUI>{group(preference.nav)}</GlassCardUI>
            <p className="px-1 text-xs font-medium text-muted-foreground">
                Lists
            </p>
            <GlassCardUI>{group(preference.sections)}</GlassCardUI>
        </section>
    );
}
