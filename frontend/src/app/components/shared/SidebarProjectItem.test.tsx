import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { listProjectChats, listTabularReviews } from "@/app/lib/mikeApi";
import type {
  Chat,
  Project,
  TabularReview,
} from "@/app/components/shared/types";
import {
  PROJECT_RECENT_ITEM_PAGE_SIZE,
  SidebarProjectItem,
  mergeProjectRecentItems,
  projectMenuEntries,
} from "./SidebarProjectItem";
import { listenForProjectFilesPanel } from "@/app/lib/projectFilesPanel";
import { projectColor } from "@/app/lib/projectColors";
import {
  getSidebarPreference,
  resetSidebarPreferenceCache,
} from "@/app/lib/sidebarPreference";

vi.mock("next/image", () => ({
  default: ({ className }: { className?: string }) => (
    <span aria-hidden="true" className={className} />
  ),
}));

vi.mock("@/app/lib/mikeApi", () => ({
  listProjectChats: vi.fn(),
  listTabularReviews: vi.fn(),
}));

let projectSeq = 0;
function project(): Project {
  // A fresh id per test keeps the module-level cache from leaking between
  // tests.
  projectSeq += 1;
  return { id: `project-${projectSeq}`, name: "Atlas" } as Project;
}

function chat(id: string, title: string | null, updatedAt: string): Chat {
  return {
    id,
    title,
    project_id: "p",
    user_id: "u",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: updatedAt,
  };
}

function review(id: string, title: string, updatedAt: string): TabularReview {
  return {
    id,
    title,
    project_id: "p",
    user_id: "u",
    columns_config: null,
    workflow_id: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: updatedAt,
  };
}

function renderItem(
  current: Project,
  options: { pathname?: string; expanded?: boolean } = {},
) {
  const onExpandedChange = vi.fn();
  const onOpenProject = vi.fn();
  const view = render(
    <SidebarProjectItem
      project={current}
      pathname={options.pathname ?? "/assistant"}
      expanded={options.expanded ?? true}
      onExpandedChange={onExpandedChange}
      onOpenProject={onOpenProject}
    />,
  );
  return { ...view, onExpandedChange, onOpenProject };
}

describe("mergeProjectRecentItems", () => {
  it("interleaves chats and reviews newest first with project links", () => {
    const items = mergeProjectRecentItems(
      "p1",
      [
        chat("c1", "Old chat", "2026-10-01T00:00:00Z"),
        chat("c2", null, "2026-10-04T00:00:00Z"),
      ],
      [review("r1", "Lease review", "2026-10-03T00:00:00Z")],
    );

    expect(items.map((item) => [item.kind, item.title, item.href])).toEqual([
      ["chat", "Untitled chat", "/projects/p1/assistant/chat/c2"],
      ["review", "Lease review", "/projects/p1/tabular-reviews/r1"],
      ["chat", "Old chat", "/projects/p1/assistant/chat/c1"],
    ]);
  });
});

describe("SidebarProjectItem", () => {
  beforeEach(() => {
    vi.mocked(listProjectChats).mockReset();
    vi.mocked(listTabularReviews).mockReset();
    vi.mocked(listProjectChats).mockResolvedValue([
      chat("c1", "Due diligence", "2026-10-02T00:00:00Z"),
    ]);
    vi.mocked(listTabularReviews).mockResolvedValue([
      review("r1", "Lease review", "2026-10-05T00:00:00Z"),
    ]);
  });

  it("does not load anything while collapsed", () => {
    const { onExpandedChange } = renderItem(project(), { expanded: false });

    fireEvent.click(
      screen.getByRole("button", {
        name: "Show the agent, files and reviews of Atlas",
      }),
    );

    expect(onExpandedChange).toHaveBeenCalledWith(true);
    expect(listProjectChats).not.toHaveBeenCalled();
  });

  it("opens the files over an open workspace of the project instead of navigating", async () => {
    const current = project();
    renderItem(current);
    const files = await screen.findByRole("link", { name: "Files: Atlas" });

    // Nothing listening: the link navigates as usual.
    expect(fireEvent.click(files)).toBe(true);

    const open = vi.fn();
    const stop = listenForProjectFilesPanel(current.id, open);
    expect(fireEvent.click(files)).toBe(false);
    expect(open).toHaveBeenCalledTimes(1);
    // A new tab still gets the Files page.
    expect(fireEvent.click(files, { metaKey: true })).toBe(true);
    stop();
    expect(fireEvent.click(files)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("lists the project's chats and reviews newest first when expanded", async () => {
    const current = project();
    renderItem(current);

    await screen.findByRole("link", { name: "Chat: Due diligence" });
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("aria-label"))).toEqual([
      "Agent: Atlas",
      "Files: Atlas",
      "Tabular Reviews: Atlas",
      "Tabular review: Lease review",
      "Chat: Due diligence",
    ]);
    expect(links[0]).toHaveAttribute(
      "href",
      `/projects/${current.id}/assistant/chat`,
    );
    expect(links[1]).toHaveAttribute("href", `/projects/${current.id}/files`);
    expect(links[2]).toHaveAttribute(
      "href",
      `/projects/${current.id}/tabular-reviews`,
    );
    expect(links[3]).toHaveAttribute(
      "href",
      `/projects/${current.id}/tabular-reviews/r1`,
    );
    expect(listTabularReviews).toHaveBeenCalledWith(
      current.id,
      expect.objectContaining({
        offset: 0,
        limit: 11,
        sortKey: "updated",
        sortDirection: "desc",
      }),
    );
  });

  it("does not re-merge the loaded items when it re-renders unchanged", async () => {
    const current = project();
    const { rerender } = renderItem(current);
    await screen.findByRole("link", { name: "Chat: Due diligence" });
    const parse = vi.spyOn(Date, "parse");
    try {
      rerender(
        <SidebarProjectItem
          project={current}
          pathname="/assistant/other"
          expanded
          onExpandedChange={vi.fn()}
          onOpenProject={vi.fn()}
        />,
      );
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it("marks the open chat as the current page", async () => {
    const current = project();
    renderItem(current, {
      pathname: `/projects/${current.id}/assistant/chat/c1`,
    });

    expect(
      await screen.findByRole("link", { name: "Chat: Due diligence" }),
    ).toHaveAttribute("aria-current", "page");
  });

  it("shows more rows with See more until everything is listed", async () => {
    const total = PROJECT_RECENT_ITEM_PAGE_SIZE + 2;
    vi.mocked(listProjectChats).mockResolvedValue(
      Array.from({ length: total }, (_, index) =>
        chat(`c${index}`, `Chat ${index}`, `2026-09-0${index + 1}T00:00:00Z`),
      ),
    );
    vi.mocked(listTabularReviews).mockResolvedValue([]);
    renderItem(project());

    const itemLinks = () =>
      screen.queryAllByRole("link", { name: /^(Chat|Tabular review):/ });
    await waitFor(() =>
      expect(itemLinks()).toHaveLength(PROJECT_RECENT_ITEM_PAGE_SIZE),
    );
    expect(
      screen.queryByRole("link", { name: "View all in project" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "See more" }));

    await waitFor(() => expect(itemLinks()).toHaveLength(total));
    expect(screen.queryByRole("button", { name: "See more" })).toBeNull();
  });

  it("fetches the next page of reviews when See more needs it", async () => {
    const current = project();
    vi.mocked(listProjectChats).mockResolvedValue([]);
    // Eleven rows tells the client there are more than one page of ten.
    vi.mocked(listTabularReviews)
      .mockResolvedValueOnce(
        Array.from({ length: 11 }, (_, index) =>
          review(`r${index}`, `Review ${index}`, `2026-09-${10 + index}T00:00:00Z`),
        ),
      )
      .mockResolvedValueOnce([
        review("r-old", "Oldest review", "2026-08-01T00:00:00Z"),
      ]);
    renderItem(current);

    await screen.findByRole("link", { name: "Tabular review: Review 9" });
    fireEvent.click(screen.getByRole("button", { name: "See more" }));
    fireEvent.click(await screen.findByRole("button", { name: "See more" }));

    expect(
      await screen.findByRole("link", { name: "Tabular review: Oldest review" }),
    ).toBeInTheDocument();
    expect(listTabularReviews).toHaveBeenLastCalledWith(
      current.id,
      expect.objectContaining({ offset: 10, limit: 11 }),
    );
  });

  it("keeps a refreshed chat list when a See more page lands afterwards", async () => {
    // See more starts a review-page request; navigating inside the active
    // project refreshes the list (here: a new chat) before that request
    // finishes. The late page must not bring back the list that was on
    // screen when See more was clicked.
    const current = project();
    const firstPage = Array.from({ length: 11 }, (_, index) =>
      review(`r${index}`, `Review ${index}`, `2026-09-${10 + index}T00:00:00Z`),
    );
    let finishPage: (rows: TabularReview[]) => void = () => {};
    vi.mocked(listProjectChats).mockResolvedValue([]);
    vi.mocked(listTabularReviews).mockImplementation(
      (_projectId, options) =>
        options?.offset
          ? new Promise((resolve) => (finishPage = resolve))
          : Promise.resolve(firstPage),
    );
    const { rerender } = renderItem(current, {
      pathname: `/projects/${current.id}`,
    });
    await screen.findByRole("link", { name: "Tabular review: Review 9" });

    fireEvent.click(screen.getByRole("button", { name: "See more" }));
    await waitFor(() =>
      expect(listTabularReviews).toHaveBeenCalledWith(
        current.id,
        expect.objectContaining({ offset: 10 }),
      ),
    );

    vi.mocked(listProjectChats).mockResolvedValue([
      chat("c-new", "New matter chat", "2026-10-05T00:00:00Z"),
    ]);
    rerender(
      <SidebarProjectItem
        project={current}
        pathname={`/projects/${current.id}/assistant/chat/c-new`}
        expanded
        onExpandedChange={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );
    await screen.findByRole("link", { name: "Chat: New matter chat" });

    // Recent enough that it would show if it were merged. It started before
    // the refresh, so it is dropped instead.
    finishPage([review("r-late", "Late page review", "2026-10-04T00:00:00Z")]);
    await screen.findByRole("button", { name: "See more" });
    expect(
      screen.getByRole("link", { name: "Chat: New matter chat" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Tabular review: Late page review" }),
    ).not.toBeInTheDocument();
  });

  it("drops a See more page that started before a refresh", async () => {
    // Reviews page newest-updated first. A review created while a page is in
    // flight shifts every offset by one, so that page no longer lines up
    // with the refreshed list: merging it would skip a review and could
    // carry a stale "no more pages" flag.
    const current = project();
    const older = Array.from({ length: 11 }, (_, index) =>
      review(`r${index}`, `Review ${index}`, `2026-09-${10 + index}T00:00:00Z`),
    );
    const created = review("r-new", "New review", "2026-10-05T00:00:00Z");
    let firstPageCalls = 0;
    let laterPageCalls = 0;
    let finishStalePage: (rows: TabularReview[]) => void = () => {};
    vi.mocked(listProjectChats).mockResolvedValue([]);
    vi.mocked(listTabularReviews).mockImplementation((_projectId, options) => {
      if (!options?.offset) {
        firstPageCalls += 1;
        return Promise.resolve(
          firstPageCalls === 1 ? older : [created, ...older.slice(0, 10)],
        );
      }
      laterPageCalls += 1;
      return laterPageCalls === 1
        ? new Promise((resolve) => (finishStalePage = resolve))
        : Promise.resolve(older.slice(9));
    });
    const { rerender } = renderItem(current, {
      pathname: `/projects/${current.id}`,
    });
    await screen.findByRole("link", { name: "Tabular review: Review 9" });

    fireEvent.click(screen.getByRole("button", { name: "See more" }));
    await waitFor(() => expect(laterPageCalls).toBe(1));

    rerender(
      <SidebarProjectItem
        project={current}
        pathname={`/projects/${current.id}/tabular-reviews/r-new`}
        expanded
        onExpandedChange={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );
    await screen.findByRole("link", { name: "Tabular review: New review" });

    // The stale page holds only the old 11th review and says there is
    // nothing after it.
    finishStalePage([older[10]]);
    // The button reads "Loading..." until the page settles.
    await screen.findByRole("button", { name: "See more" });

    // The refreshed list still has more to load, so See more asks the
    // server again from the refreshed offset.
    fireEvent.click(screen.getByRole("button", { name: "See more" }));
    await waitFor(() => expect(laterPageCalls).toBe(2));
    expect(listTabularReviews).toHaveBeenLastCalledWith(
      current.id,
      expect.objectContaining({ offset: 10 }),
    );
  });

  it("shows only the project's sections when it has no chats or reviews", async () => {
    vi.mocked(listProjectChats).mockResolvedValue([]);
    vi.mocked(listTabularReviews).mockResolvedValue([]);
    renderItem(project());

    await waitFor(() => expect(listTabularReviews).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getAllByRole("link")).toHaveLength(3),
    );
    expect(screen.getByRole("link", { name: "Agent: Atlas" })).toBeInTheDocument();
  });

  it("highlights the section the reader is in", async () => {
    const current = project();
    renderItem(current, { pathname: `/projects/${current.id}/tabular-reviews` });

    expect(
      await screen.findByRole("link", { name: "Tabular Reviews: Atlas" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      screen.getByRole("link", { name: "Agent: Atlas" }),
    ).not.toHaveAttribute("aria-current");
  });

  it("still lists chats when only the reviews request fails, with a retry", async () => {
    vi.mocked(listTabularReviews).mockRejectedValueOnce(new Error("boom"));
    renderItem(project());

    expect(
      await screen.findByRole("link", { name: "Chat: Due diligence" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Some items could not be loaded.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("link", { name: "Tabular review: Lease review" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers a retry instead of the empty state when one request fails", async () => {
    vi.mocked(listProjectChats).mockRejectedValueOnce(new Error("boom"));
    vi.mocked(listTabularReviews).mockResolvedValueOnce([]);
    renderItem(project());

    expect(
      await screen.findByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("link", { name: "Chat: Due diligence" }),
    ).toBeInTheDocument();
  });

  it("keeps the loaded items and offers a retry when a refresh fails", async () => {
    const current = project();
    const { rerender } = renderItem(current, {
      pathname: `/projects/${current.id}`,
    });
    await screen.findByRole("link", { name: "Chat: Due diligence" });

    vi.mocked(listProjectChats).mockRejectedValueOnce(new Error("boom"));
    vi.mocked(listTabularReviews).mockRejectedValueOnce(new Error("boom"));
    rerender(
      <SidebarProjectItem
        project={current}
        pathname={`/projects/${current.id}/assistant`}
        expanded
        onExpandedChange={vi.fn()}
        onOpenProject={vi.fn()}
      />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not refresh items.",
    );
    expect(
      screen.getByRole("link", { name: "Chat: Due diligence" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(screen.queryByRole("alert")).not.toBeInTheDocument(),
    );
    expect(
      screen.getByRole("link", { name: "Tabular review: Lease review" }),
    ).toBeInTheDocument();
  });

  it("offers a retry when both requests fail", async () => {
    vi.mocked(listProjectChats).mockRejectedValueOnce(new Error("boom"));
    vi.mocked(listTabularReviews).mockRejectedValueOnce(new Error("boom"));
    renderItem(project());

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(
        screen.getByRole("link", { name: "Chat: Due diligence" }),
      ).toBeInTheDocument(),
    );
  });
});

describe("project actions menu", () => {
  const labels = (role: Project["access_role"], pinned = false) =>
    projectMenuEntries({ access_role: role }, { pinned, canPin: true }).map(
      (entry) =>
        entry.kind === "separator"
          ? "|"
          : `${entry.label}${entry.disabled ? " (disabled)" : ""}`,
    );

  it("offers managing actions only to owners, in Legora's order", () => {
    expect(labels("owner", true)).toEqual([
      "Unpin project",
      "|",
      "View details",
      "Invite members",
      "Edit project",
      "|",
      "Leave project (disabled)",
      "Delete project",
    ]);
    for (const role of ["editor", "viewer", undefined] as const) {
      expect(labels(role)).toEqual([
        "Pin project",
        "|",
        "View details",
        "|",
        "Leave project (disabled)",
      ]);
    }
  });

  it("disables Pin when no more projects can be pinned", () => {
    const [pin] = projectMenuEntries(
      { access_role: "owner" },
      { pinned: false, canPin: false },
    );
    expect(pin).toMatchObject({ id: "pin", disabled: true });
  });

  function openMenu(name: string) {
    // Radix opens on pointerdown, not click.
    const trigger = screen.getByRole("button", { name: `Actions for ${name}` });
    fireEvent.pointerDown(
      trigger,
      new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
    );
    fireEvent.click(trigger);
  }

  function renderWithMenu(current: Project, pinned = false) {
    const onTogglePinned = vi.fn();
    const onProjectAction = vi.fn();
    render(
      <SidebarProjectItem
        project={current}
        pathname="/assistant"
        expanded={false}
        onExpandedChange={vi.fn()}
        onOpenProject={vi.fn()}
        showRecentItems={false}
        pinned={pinned}
        onTogglePinned={onTogglePinned}
        onProjectAction={onProjectAction}
      />,
    );
    return { onTogglePinned, onProjectAction };
  }

  it("has no menu without its handlers", () => {
    renderItem(project(), { expanded: false });
    expect(
      screen.queryByRole("button", { name: "Actions for Atlas" }),
    ).toBeNull();
  });

  it("pins the project and asks for the chosen dialog", async () => {
    const current = { ...project(), access_role: "owner" } as Project;
    const { onTogglePinned, onProjectAction } = renderWithMenu(current);

    openMenu("Atlas");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin project" }));
    expect(onTogglePinned).toHaveBeenCalledTimes(1);

    for (const [label, action] of [
      ["View details", "details"],
      ["Invite members", "access"],
      ["Edit project", "edit"],
      ["Delete project", "delete"],
    ] as const) {
      openMenu("Atlas");
      fireEvent.click(await screen.findByRole("menuitem", { name: label }));
      expect(onProjectAction).toHaveBeenLastCalledWith(action);
    }
    expect(onProjectAction).toHaveBeenCalledTimes(4);
  });

  it("gives the project's icon the colour chosen in the menu, and remembers it", async () => {
    window.localStorage.removeItem("mike.sidebarPreference");
    resetSidebarPreferenceCache();
    const current = { ...project(), access_role: "viewer" } as Project;
    const { container } = render(
      <SidebarProjectItem
        project={current}
        pathname="/assistant"
        expanded={false}
        onExpandedChange={vi.fn()}
        onOpenProject={vi.fn()}
        showRecentItems={false}
        onTogglePinned={vi.fn()}
        onProjectAction={vi.fn()}
      />,
    );
    const binder = () => container.querySelector("[data-icon^='project'] rect")!;
    expect(binder()).toHaveAttribute("fill", projectColor("tan").fill);

    openMenu("Atlas");
    expect(
      await screen.findByRole("menuitemradio", { name: "Default" }),
    ).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Green" }));
    expect(binder()).toHaveAttribute("fill", projectColor("green").fill);
    expect(getSidebarPreference().projectColors).toEqual({
      [current.id]: "green",
    });

    openMenu("Atlas");
    expect(
      await screen.findByRole("menuitemradio", { name: "Green" }),
    ).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Default" }));
    expect(binder()).toHaveAttribute("fill", projectColor("tan").fill);
    expect(getSidebarPreference().projectColors).toEqual({});
  });

  it("opens the same actions on a right click", async () => {
    const current = { ...project(), access_role: "owner" } as Project;
    const { onProjectAction } = renderWithMenu(current);

    fireEvent.contextMenu(screen.getByTitle("Atlas"), {
      clientX: 40,
      clientY: 120,
    });
    expect(
      await screen.findByRole("menuitemradio", { name: "Blue" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit project" }));
    expect(onProjectAction).toHaveBeenCalledExactlyOnceWith("edit");
  });

  it("has no right-click menu without its handlers", () => {
    renderItem(project(), { expanded: false });
    fireEvent.contextMenu(screen.getByTitle("Atlas"));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows Leave disabled and offers a viewer only the details", async () => {
    const current = { ...project(), access_role: "viewer" } as Project;
    const { onProjectAction } = renderWithMenu(current, true);

    openMenu("Atlas");
    const leave = await screen.findByRole("menuitem", { name: "Leave project" });
    expect(leave).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("menuitem", { name: "Unpin project" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Edit project" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete project" })).toBeNull();
    fireEvent.click(leave);
    expect(onProjectAction).not.toHaveBeenCalled();
  });
});
