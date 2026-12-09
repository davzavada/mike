import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDocketStore } from "@/app/lib/docketStore";
import * as api from "@/app/lib/mikeApi";
import { DeadlineFlag } from "./DeadlineFlag";
import { courtCase, dayFromNow, deadline } from "./__tests__/docketTestKit";
import { ProjectDeadlineFlag } from "./ProjectDeadlineFlag";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listDeadlines: vi.fn(),
    listCourtCases: vi.fn(),
}));

const flag = () => screen.queryByRole("img", { name: /^Next deadline/ });
const news = () => screen.queryByRole("img", { name: "New in court proceedings" });

describe("the flag beside a project", () => {
    it("is not there without a deadline or court news", () => {
        const view = render(<DeadlineFlag deadlines={[]} courtCases={[courtCase()]} />);
        expect(view.container).toBeEmptyDOMElement();
    });

    it.each([
        [-3, "overdue"],
        [0, "today"],
        [3, "soon"],
        [7, "near"],
        [8, "later"],
    ])("shows how close the next deadline is (%i days: %s)", (days, urgency) => {
        render(
            <DeadlineFlag
                deadlines={[
                    deadline({ id: "far", due_on: dayFromNow(60) }),
                    deadline({ due_on: dayFromNow(days) }),
                    deadline({ id: "done", due_on: dayFromNow(-30), completed_at: "2026-12-01T00:00:00Z" }),
                ]}
                courtCases={[]}
            />,
        );
        expect(flag()).toHaveAttribute("data-urgency", urgency);
        expect(news()).not.toBeInTheDocument();
    });

    it("marks court news on its own, with or without a deadline", () => {
        const view = render(<DeadlineFlag deadlines={[]} courtCases={[courtCase({ new_count: 2 })]} />);
        expect(news()).toBeInTheDocument();
        expect(flag()).not.toBeInTheDocument();
        view.rerender(<DeadlineFlag deadlines={[deadline()]} courtCases={[courtCase({ new_count: 2 })]} />);
        expect(news()).toBeInTheDocument();
        expect(flag()).toBeInTheDocument();
    });
});

describe("the flag of one project or folder", () => {
    beforeEach(() => {
        resetDocketStore();
        vi.mocked(api.listDeadlines).mockResolvedValue([
            deadline({ due_on: dayFromNow(30) }),
            deadline({ id: "folder", folder_id: "f1", due_on: dayFromNow(5) }),
            deadline({ id: "other", project_id: "p2", due_on: dayFromNow(0) }),
        ]);
        vi.mocked(api.listCourtCases).mockResolvedValue([courtCase({ new_count: 1 })]);
    });

    it("counts everything in the project", async () => {
        render(<ProjectDeadlineFlag projectId="p1" />);
        await waitFor(() => expect(flag()).toHaveAttribute("data-urgency", "near"));
        expect(news()).toBeInTheDocument();
    });

    it("counts only what is filed under the folder", async () => {
        const view = render(<ProjectDeadlineFlag projectId="p1" folderId="f1" />);
        await waitFor(() => expect(flag()).toHaveAttribute("data-urgency", "near"));
        expect(news()).not.toBeInTheDocument();
        view.rerender(<ProjectDeadlineFlag projectId="p1" folderId="f2" />);
        expect(flag()).not.toBeInTheDocument();
    });

    it("shows nothing for a project without either", async () => {
        const view = render(<ProjectDeadlineFlag projectId="p3" />);
        await waitFor(() => expect(api.listDeadlines).toHaveBeenCalled());
        expect(view.container).toBeEmptyDOMElement();
    });
});
