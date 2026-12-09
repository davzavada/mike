import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteProject, getProject } from "@/app/lib/mikeApi";
import {
  listenForProjectRemoved,
  openProjectAction,
  requestProjectAction,
  resetQueuedProjectAction,
} from "@/app/lib/projectActions";
import { ProjectWorkspaceProvider } from "./ProjectWorkspace";

const state = vi.hoisted(() => ({ segments: ["assistant", "chat"] }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  // The agent page: the workspace renders without its shell there.
  useSelectedLayoutSegments: () => state.segments,
}));

vi.mock("@/app/lib/mikeApi", () => ({
  createTabularReview: vi.fn(),
  deleteProject: vi.fn(async () => undefined),
  getProject: vi.fn(),
  getProjectAccess: vi.fn(async () => ({ grants: [] })),
  getProjectPeople: vi.fn(),
  listProjectChats: vi.fn(),
  updateProject: vi.fn(),
}));

vi.mock("@/app/contexts/AuthContext", () => ({
  useAuth: () => ({ user: { id: "user-1", email: "user@example.com" } }),
}));

vi.mock("./ProjectPageParts", () => ({ ProjectPageHeader: () => null }));
vi.mock("@/app/components/tabular/NewTRModal", () => ({
  NewTRModal: () => null,
}));
vi.mock("./ProjectMemoryModal", () => ({ ProjectMemoryModal: () => null }));
vi.mock("@/app/components/popups/PermissionDeniedPopup", () => ({
  PermissionDeniedPopup: () => null,
}));
vi.mock("@/app/components/popups/ConfirmPopup", () => ({
  ConfirmPopup: ({
    open,
    onConfirm,
  }: {
    open: boolean;
    onConfirm: () => void;
  }) => (open ? <button onClick={onConfirm}>Confirm delete</button> : null),
}));
vi.mock("@/app/components/modals/AccessModal", () => ({
  AccessModal: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="Access" /> : null,
}));
vi.mock("./ProjectDetailsModal", () => ({
  ProjectDetailsModal: ({
    open,
    canEdit,
  }: {
    open: boolean;
    canEdit: boolean;
  }) =>
    open ? (
      <div role="dialog" aria-label={canEdit ? "Edit details" : "Details"} />
    ) : null,
}));

const ownerProject = {
  id: "project-1",
  name: "Atlas",
  access_role: "owner",
  memory_enabled: false,
};

function renderWorkspace() {
  return render(
    <ProjectWorkspaceProvider projectId="project-1">
      <div />
    </ProjectWorkspaceProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  state.segments = ["assistant", "chat"];
  resetQueuedProjectAction();
  vi.mocked(getProject).mockResolvedValue(ownerProject as never);
});

describe("ProjectWorkspaceProvider and the sidebar's project menu", () => {
  it("opens a request queued before the project was opened, once loaded", async () => {
    const navigate = vi.fn();
    openProjectAction("project-1", "details", navigate);
    expect(navigate).toHaveBeenCalledWith(
      "/projects/project-1/assistant/chat",
    );

    renderWorkspace();

    // Read-only even for an owner: "View details", not "Edit project".
    expect(
      await screen.findByRole("dialog", { name: "Details" }),
    ).toBeInTheDocument();
    expect(getProject).toHaveBeenCalledWith("project-1");
  });

  it("keeps a queued request through React's development double effects", async () => {
    openProjectAction("project-1", "edit", vi.fn());

    render(
      <StrictMode>
        <ProjectWorkspaceProvider projectId="project-1">
          <div />
        </ProjectWorkspaceProvider>
      </StrictMode>,
    );

    expect(
      await screen.findByRole("dialog", { name: "Edit details" }),
    ).toBeInTheDocument();
  });

  it("does not open a request for one project in another", async () => {
    const view = renderWorkspace();
    act(() => {
      requestProjectAction("project-1", "details");
    });
    view.rerender(
      <ProjectWorkspaceProvider projectId="project-2">
        <div />
      </ProjectWorkspaceProvider>,
    );
    vi.mocked(getProject).mockResolvedValue({
      ...ownerProject,
      id: "project-2",
    } as never);
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not load the project on the agent page until a dialog needs it", () => {
    renderWorkspace();
    expect(getProject).not.toHaveBeenCalled();
    expect(requestProjectAction("project-2", "details")).toBe(false);
    expect(getProject).not.toHaveBeenCalled();
  });

  it("answers requests while mounted: edit, access", async () => {
    renderWorkspace();

    act(() => {
      expect(requestProjectAction("project-1", "edit")).toBe(true);
    });
    expect(
      await screen.findByRole("dialog", { name: "Edit details" }),
    ).toBeInTheDocument();

    act(() => {
      requestProjectAction("project-1", "access");
    });
    expect(
      await screen.findByRole("dialog", { name: "Access" }),
    ).toBeInTheDocument();
  });

  it("confirms a delete, then tells the sidebar the project is gone", async () => {
    const removed = vi.fn();
    const stop = listenForProjectRemoved(removed);
    const user = userEvent.setup();
    renderWorkspace();

    act(() => {
      requestProjectAction("project-1", "delete");
    });
    await user.click(
      await screen.findByRole("button", { name: "Confirm delete" }),
    );

    await waitFor(() => expect(removed).toHaveBeenCalledWith("project-1"));
    expect(deleteProject).toHaveBeenCalledWith("project-1");
    stop();
  });

  it("drops the request when the project cannot be loaded", async () => {
    vi.mocked(getProject).mockRejectedValue(new Error("gone"));
    renderWorkspace();

    act(() => {
      requestProjectAction("project-1", "details");
    });

    await waitFor(() => expect(getProject).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
