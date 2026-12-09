import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getProject, listProjectsPage } from "@/app/lib/mikeApi";
import type { Project } from "@/app/components/shared/types";
import { AppSidebar } from "./AppSidebar";
import {
  DEFAULT_SIDEBAR_PREFERENCE,
  getSidebarPreference,
  resetSidebarPreferenceCache,
  saveSidebarPreference,
} from "@/app/lib/sidebarPreference";
import {
  notifyProjectRemoved,
  resetQueuedProjectAction,
  takeQueuedProjectAction,
} from "@/app/lib/projectActions";

const state = vi.hoisted(() => ({
  workspaceId: "personal" as string | null,
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push }),
  usePathname: () => "/assistant",
}));

vi.mock("next/image", () => ({
  default: ({ className }: { className?: string }) => (
    <span aria-hidden="true" className={className} />
  ),
}));

vi.mock("@/app/lib/mikeApi", () => ({
  getProject: vi.fn(),
  listProjectsPage: vi.fn(),
  listProjectChats: vi.fn(async () => []),
  listTabularReviews: vi.fn(async () => []),
  getTabularReviewHistoryStatuses: vi.fn(async () => []),
}));

vi.mock("@/app/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "pinned-user", email: "alice@example.com" },
    signOut: vi.fn(),
  }),
}));

vi.mock("@/app/contexts/UserProfileContext", () => ({
  useUserProfile: () => ({ profile: { displayName: "Alice", tier: "Free" } }),
}));

vi.mock("@/app/contexts/ChatHistoryContext", () => ({
  useChatHistoryContext: () => ({
    chats: [],
    hasMoreChats: false,
    loadingMoreChats: false,
    loadMoreChats: vi.fn(),
    setCurrentChatId: vi.fn(),
  }),
}));

vi.mock("@/app/contexts/WorkspaceContext", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/app/contexts/WorkspaceContext")
  >()),
  useWorkspaceParam: () => state.workspaceId ?? undefined,
  useWorkspace: () => ({
    workspaceId: state.workspaceId,
    organizations: [],
    activeOrganization: null,
    setWorkspace: vi.fn(),
    refreshOrganizations: vi.fn(),
  }),
}));

vi.mock("@mike/ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mike/ui")>()),
  MikeIcon: () => <span aria-hidden="true" />,
}));

const project = (
  id: string,
  name: string,
  extra: Partial<Project> = {},
): Project => ({
  id,
  user_id: "pinned-user",
  name,
  cm_number: null,
  practice: null,
  memory_enabled: false,
  org_id: null,
  access_role: "owner",
  created_at: "2026-09-01T00:00:00.000Z",
  updated_at: "2026-09-01T00:00:00.000Z",
  ...extra,
});

/** The project rows, top to bottom, by their actions buttons. */
const projectRowNames = () =>
  screen
    .queryAllByRole("button", { name: /^Actions for / })
    .map((button) =>
      button.getAttribute("aria-label")!.replace("Actions for ", ""),
    );

function pin(...ids: string[]) {
  saveSidebarPreference({ ...DEFAULT_SIDEBAR_PREFERENCE, pinnedProjects: ids });
}

function openMenu(name: string) {
  const trigger = screen.getByRole("button", { name: `Actions for ${name}` });
  fireEvent.pointerDown(
    trigger,
    new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
  );
  fireEvent.click(trigger);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.workspaceId = "personal";
  window.localStorage.clear();
  resetSidebarPreferenceCache();
  resetQueuedProjectAction();
});

describe("AppSidebar pinned projects", () => {
  it("lists pinned projects first, then a separator, then the recent ones", async () => {
    vi.mocked(listProjectsPage).mockResolvedValue([
      project("a1", "Alpha"),
      project("b1", "Beta"),
      project("c1", "Gamma"),
    ]);
    vi.mocked(getProject).mockImplementation(async (id) => {
      if (id === "far1") return project("far1", "Far away");
      if (id === "org1") return project("org1", "Other firm", { org_id: "org-x" });
      throw new Error("not found");
    });
    pin("c1", "gone1", "far1", "org1");

    render(<AppSidebar isOpen onToggle={vi.fn()} />);

    await waitFor(() =>
      expect(projectRowNames()).toEqual(["Gamma", "Far away", "Alpha", "Beta"]),
    );
    // Only the pins the recent page did not cover were fetched.
    expect(vi.mocked(getProject).mock.calls.map(([id]) => id).sort()).toEqual([
      "far1",
      "gone1",
      "org1",
    ]);
    const lastPinned = screen.getByRole("button", { name: "Actions for Far away" });
    const firstRecent = screen.getByRole("button", { name: "Actions for Alpha" });
    expect(
      screen
        .getAllByRole("separator")
        .some(
          (separator) =>
            lastPinned.compareDocumentPosition(separator) &
              Node.DOCUMENT_POSITION_FOLLOWING &&
            separator.compareDocumentPosition(firstRecent) &
              Node.DOCUMENT_POSITION_FOLLOWING,
        ),
    ).toBe(true);
  });

  it("draws no separator without pinned projects", async () => {
    vi.mocked(listProjectsPage).mockResolvedValue([project("a5", "Alpha")]);
    render(<AppSidebar isOpen onToggle={vi.fn()} />);
    await waitFor(() => expect(projectRowNames()).toEqual(["Alpha"]));
    // The list holding the project rows (each row's own root element).
    const list = screen
      .getByRole("button", { name: "Actions for Alpha" })
      .closest(".group")!.parentElement!.parentElement;
    expect(
      screen
        .queryAllByRole("separator")
        .some((separator) => separator.parentElement === list),
    ).toBe(false);
  });

  it("pins and unpins from the row's menu, keeping the choice", async () => {
    vi.mocked(listProjectsPage).mockResolvedValue([
      project("a2", "Alpha"),
      project("b2", "Beta"),
    ]);

    render(<AppSidebar isOpen onToggle={vi.fn()} />);
    await waitFor(() => expect(projectRowNames()).toEqual(["Alpha", "Beta"]));

    openMenu("Beta");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin project" }));
    await waitFor(() => expect(projectRowNames()).toEqual(["Beta", "Alpha"]));
    expect(getSidebarPreference().pinnedProjects).toEqual(["b2"]);

    openMenu("Beta");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Unpin project" }),
    );
    await waitFor(() => expect(projectRowNames()).toEqual(["Alpha", "Beta"]));
    expect(getSidebarPreference().pinnedProjects).toEqual([]);
    expect(getProject).not.toHaveBeenCalled();
  });

  it("opens the project to show a dialog its workspace owns", async () => {
    vi.mocked(listProjectsPage).mockResolvedValue([project("a3", "Alpha")]);

    render(<AppSidebar isOpen onToggle={vi.fn()} />);
    await waitFor(() => expect(projectRowNames()).toEqual(["Alpha"]));

    openMenu("Alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit project" }));

    expect(state.push).toHaveBeenCalledWith("/projects/a3/assistant/chat");
    expect(takeQueuedProjectAction("a3")).toBe("edit");
  });

  it("drops a deleted project from the list and from the pins", async () => {
    vi.mocked(listProjectsPage).mockResolvedValue([
      project("a4", "Alpha"),
      project("b4", "Beta"),
    ]);
    pin("a4");

    render(<AppSidebar isOpen onToggle={vi.fn()} />);
    await waitFor(() => expect(projectRowNames()).toEqual(["Alpha", "Beta"]));

    act(() => notifyProjectRemoved("a4"));

    await waitFor(() => expect(projectRowNames()).toEqual(["Beta"]));
    expect(getSidebarPreference().pinnedProjects).toEqual([]);
  });
});
