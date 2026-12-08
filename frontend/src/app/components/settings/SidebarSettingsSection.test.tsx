import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import {
    getSidebarPreference,
    resetSidebarPreferenceCache,
} from "@/app/lib/sidebarPreference";
import { SidebarSettingsSection } from "./SidebarSettingsSection";

beforeEach(() => {
    window.localStorage.clear();
    resetSidebarPreferenceCache();
});

describe("SidebarSettingsSection", () => {
    it("chooses what comes first and how many recent items are listed", async () => {
        const user = userEvent.setup();
        render(<SidebarSettingsSection />);

        await user.click(screen.getByRole("button", { name: "Show first" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "Chats" }));
        expect(getSidebarPreference().sections[0]).toBe("history");

        await user.click(screen.getByRole("button", { name: "Recent chats" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "3" }));
        expect(getSidebarPreference().recentChats).toBe(3);

        await user.click(screen.getByRole("button", { name: "Recent projects" }));
        await user.click(await screen.findByRole("menuitemradio", { name: "10" }));
        expect(getSidebarPreference().recentProjects).toBe(10);
    });
});
