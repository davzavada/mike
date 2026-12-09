import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@/app/components/shared/types";
import { resetDocketStore } from "@/app/lib/docketStore";
import * as api from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";
import { resetCourtsCache } from "./ConnectCourtCaseModal";
import { courtCase, courtEvent, dayFromNow, deadline } from "./__tests__/docketTestKit";
import { ProjectDocketCards } from "./ProjectDocketCards";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listDeadlines: vi.fn(),
    listCourtCases: vi.fn(),
    createDeadline: vi.fn(),
    updateDeadline: vi.fn(),
    deleteDeadline: vi.fn(),
    listInfosoudCourts: vi.fn(),
    connectCourtCase: vi.fn(),
    refreshCourtCase: vi.fn(),
    markCourtCaseSeen: vi.fn(),
    disconnectCourtCase: vi.fn(),
}));
vi.mock("@/app/lib/userFacingError", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/userFacingError")>()),
    notifyError: vi.fn(),
}));

const project = {
    id: "p1",
    user_id: "u1",
    name: "Novák v. Stavby",
    cm_number: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    access_role: "owner",
    folders: [
        { id: "f1", project_id: "p1", user_id: "u1", name: "Odvolání", parent_folder_id: null, created_at: "", updated_at: "" },
    ],
} as unknown as Project;

const hearing = deadline({
    id: "h1",
    kind: "hearing",
    title: "Jednání, 16 C 220/2020",
    due_on: dayFromNow(12),
    due_time: "09:30",
    court_case_id: "cc1",
    note: "č. dv. 120",
});

function show(overrides: Partial<Project> = {}) {
    return render(<ProjectDocketCards project={{ ...project, ...overrides } as Project} />);
}
const deadlines = () => screen.getByRole("region", { name: "Deadlines" });
const cases = () => screen.getByRole("region", { name: "Court proceedings" });

beforeEach(() => {
    resetDocketStore();
    resetCourtsCache();
    vi.clearAllMocks();
    vi.mocked(api.listDeadlines).mockResolvedValue([
        deadline(),
        hearing,
        deadline({ id: "other", project_id: "p2", title: "Jiný projekt" }),
    ]);
    vi.mocked(api.listCourtCases).mockResolvedValue([
        courtCase(),
        courtCase({ id: "other", project_id: "p2", case_number: "1 C 1/2026" }),
    ]);
    vi.mocked(api.listInfosoudCourts).mockResolvedValue([
        { code: "NS", name: "Nejvyšší soud" },
        { code: "KSJIMBM", name: "Krajský soud v Brně" },
        { code: "OSJIMBV", name: "Okresní soud v Břeclavi" },
    ]);
});

describe("a project's deadlines", () => {
    it("lists the project's own, with how far each is", async () => {
        show();
        expect(await within(deadlines()).findByText("Odvolání")).toBeInTheDocument();
        expect(within(deadlines()).getByText("In 2 days")).toHaveAttribute("data-urgency", "soon");
        expect(within(deadlines()).getByText("In 12 days")).toHaveAttribute("data-urgency", "later");
        expect(within(deadlines()).getByText("09:30")).toBeInTheDocument();
        expect(screen.queryByText("Jiný projekt")).not.toBeInTheDocument();
        expect(within(cases()).getByText("16 C 220/2020")).toBeInTheDocument();
        expect(screen.queryByText("1 C 1/2026")).not.toBeInTheDocument();
    });

    it("waits for the project and says when there is nothing", async () => {
        vi.mocked(api.listDeadlines).mockResolvedValue([]);
        vi.mocked(api.listCourtCases).mockResolvedValue([]);
        const view = render(<ProjectDocketCards project={null} />);
        expect(screen.queryByText("No open deadlines")).not.toBeInTheDocument();
        view.rerender(<ProjectDocketCards project={project} />);
        expect(await screen.findByText("No open deadlines")).toBeInTheDocument();
        expect(screen.getByText(/No court case connected/)).toBeInTheDocument();
    });

    it("offers another try when the lists cannot be read", async () => {
        vi.mocked(api.listDeadlines).mockRejectedValueOnce(new Error("offline"));
        show();
        expect(await screen.findAllByText("Could not load")).toHaveLength(2);
        await userEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
        expect(await within(deadlines()).findByText("Odvolání")).toBeInTheDocument();
    });

    it("lets a viewer read and nothing else", async () => {
        vi.mocked(api.listDeadlines).mockResolvedValue([deadline({ can_edit: false })]);
        show({ access_role: "viewer" } as Partial<Project>);
        expect(await screen.findByRole("checkbox", { name: "Mark “Odvolání” as done" })).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Add deadline" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Connect court case" })).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: /Odvolání/ }));
        expect(screen.getByLabelText("Name")).toBeDisabled();
        expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    });

    it("takes a completed deadline off the list", async () => {
        vi.mocked(api.updateDeadline).mockResolvedValue(deadline({ completed_at: "2026-12-09T10:00:00Z" }));
        show();
        await userEvent.click(await screen.findByRole("checkbox", { name: "Mark “Odvolání” as done" }));
        expect(api.updateDeadline).toHaveBeenCalledWith("dl1", { completed: true });
        await waitFor(() => expect(within(deadlines()).queryByText("Odvolání")).not.toBeInTheDocument());
    });

    it("keeps the deadline and says so when completing fails", async () => {
        const failure = new Error("offline");
        vi.mocked(api.updateDeadline).mockRejectedValue(failure);
        show();
        const box = await screen.findByRole("checkbox", { name: "Mark “Odvolání” as done" });
        await userEvent.click(box);
        await waitFor(() =>
            expect(notifyError).toHaveBeenCalledWith(failure, { action: "mark the deadline as done" }),
        );
        expect(box).toBeEnabled();
        expect(within(deadlines()).getByText("Odvolání")).toBeInTheDocument();
    });

    it("adds a deadline to the project", async () => {
        const saved = deadline({ id: "new", title: "Vyjádření k žalobě", due_on: dayFromNow(5), due_time: "14:00", note: "datovkou" });
        vi.mocked(api.createDeadline).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(saved);
        show();
        await userEvent.click(await screen.findByRole("button", { name: "Add deadline" }));

        const add = screen.getByRole("button", { name: "Add" });
        expect(add).toBeDisabled();
        // A project the dialog was opened in is not asked for again.
        expect(screen.queryByLabelText("Project")).not.toBeInTheDocument();
        await userEvent.type(screen.getByLabelText("Name"), "  Vyjádření k žalobě ");
        fireEvent.change(screen.getByLabelText("Date"), { target: { value: saved.due_on } });
        fireEvent.change(screen.getByLabelText("Time (optional)"), { target: { value: "14:00" } });
        await userEvent.type(screen.getByLabelText("Note"), "datovkou");

        await userEvent.click(add);
        expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the deadline.");
        await userEvent.click(add);
        await waitFor(() => expect(screen.queryByLabelText("Name")).not.toBeInTheDocument());
        expect(api.createDeadline).toHaveBeenLastCalledWith("p1", {
            title: "Vyjádření k žalobě",
            due_on: saved.due_on,
            due_time: "14:00",
            note: "datovkou",
            folder_id: null,
        });
        expect(within(deadlines()).getByText("Vyjádření k žalobě")).toBeInTheDocument();
    });

    it("changes and deletes a deadline", async () => {
        vi.mocked(api.updateDeadline).mockResolvedValue(deadline({ title: "Odvolání do věci samé" }));
        vi.mocked(api.deleteDeadline).mockRejectedValueOnce(new Error("offline")).mockResolvedValue();
        show();
        await userEvent.click(await screen.findByRole("button", { name: /Odvolání/ }));
        await userEvent.type(screen.getByLabelText("Name"), " do věci samé");
        await userEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(await within(deadlines()).findByText("Odvolání do věci samé")).toBeInTheDocument();
        expect(api.updateDeadline).toHaveBeenCalledWith("dl1", {
            title: "Odvolání do věci samé",
            due_on: dayFromNow(2),
            due_time: null,
            note: null,
            folder_id: null,
        });

        await userEvent.click(screen.getByRole("button", { name: /Odvolání do věci samé/ }));
        await userEvent.click(screen.getByRole("button", { name: "Delete" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Could not delete the deadline.");
        await userEvent.click(screen.getByRole("button", { name: "Delete" }));
        await waitFor(() =>
            expect(within(deadlines()).queryByText("Odvolání do věci samé")).not.toBeInTheDocument(),
        );
        expect(api.deleteDeadline).toHaveBeenCalledWith("dl1");
    });

    it("leaves a hearing's name and date to the court", async () => {
        vi.mocked(api.updateDeadline).mockResolvedValue({ ...hearing, note: "vzít plnou moc" });
        show();
        await userEvent.click(await screen.findByRole("button", { name: /Jednání, 16 C 220\/2020/ }));
        expect(screen.getByLabelText("Name")).toBeDisabled();
        expect(screen.getByLabelText("Date")).toBeDisabled();
        expect(screen.getByText(/follows the court's record/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

        const note = screen.getByLabelText("Note");
        await userEvent.clear(note);
        await userEvent.type(note, "vzít plnou moc");
        await userEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() =>
            expect(api.updateDeadline).toHaveBeenCalledWith("h1", { note: "vzít plnou moc", folder_id: null }),
        );
    });
});

describe("a project's court cases", () => {
    const news = courtCase({
        new_count: 1,
        next_hearing: { date: dayFromNow(12), time: "09:30", room: "č. dv. 120", kind: "Jednání" },
        legal_force_on: "2026-11-30",
        folder_name: "Odvolání",
        events: [
            courtEvent({
                key: "POD_OP_PR:3",
                code: "POD_OP_PR",
                label: "Podán opravný prostředek",
                is_new: true,
                other: { case_number: "15 Co 123/2026", court_name: "Krajský soud v Brně", court_code: "KSJIMBM" },
                attributes: [{ code: "OP_DRUH", label: "Druh", value: "Odvolání" }],
            }),
            courtEvent({ key: "NAR_JED:2", code: "NAR_JED", label: "Nařízení jednání", cancelled: true }),
            courtEvent(),
        ],
    });
    const seen = { ...news, new_count: 0, events: news.events.map((event) => ({ ...event, is_new: false })) };

    it("shows what is new and records that it was looked at", async () => {
        vi.mocked(api.listCourtCases).mockResolvedValue([news]);
        vi.mocked(api.markCourtCaseSeen).mockResolvedValue(seen);
        show();
        expect(await within(cases()).findByText("1 new")).toBeInTheDocument();
        vi.mocked(api.listCourtCases).mockResolvedValue([seen]);
        await userEvent.click(within(cases()).getByRole("button", { name: /16 C 220\/2020/ }));

        const dialog = screen.getByRole("dialog");
        expect(api.markCourtCaseSeen).toHaveBeenCalledWith("cc1");
        // Looking at it clears the list's mark; the dialog keeps its own while open.
        await waitFor(() => expect(within(cases()).queryByText("1 new")).not.toBeInTheDocument());
        const rows = within(within(dialog).getByRole("region", { name: "Course of proceedings" })).getAllByRole("listitem");
        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveAttribute("data-new", "true");
        expect(within(rows[0]).getByText("New")).toBeInTheDocument();
        expect(within(rows[0]).getByText("15 Co 123/2026")).toBeInTheDocument();
        expect(within(rows[0]).getByText("Odvolání")).toBeInTheDocument();
        expect(within(rows[1]).getByText("Cancelled")).toBeInTheDocument();
        expect(rows[2]).not.toHaveAttribute("data-new");
        expect(within(dialog).getByText("Legal force")).toBeInTheDocument();
        expect(within(dialog).getByText("č. dv. 120")).toBeInTheDocument();
        expect(within(dialog).getByRole("link", { name: /16 C 220\/2020/ })).toHaveAttribute("href", news.url);
    });

    it("reads the case again on request", async () => {
        const reread = courtCase({
            new_count: 1,
            events: [courtEvent({ key: "VYD_ROZH:2", label: "Vydání rozhodnutí", is_new: true }), courtEvent()],
        });
        vi.mocked(api.refreshCourtCase)
            .mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValueOnce(reread)
            .mockResolvedValueOnce(courtCase());
        vi.mocked(api.markCourtCaseSeen).mockResolvedValue({ ...reread, new_count: 0 });
        show();
        await userEvent.click(await within(cases()).findByRole("button", { name: /16 C 220\/2020/ }));
        // Nothing new, so nothing to record.
        expect(api.markCourtCaseSeen).not.toHaveBeenCalled();

        const check = screen.getByRole("button", { name: "Check now" });
        await userEvent.click(check);
        expect(await screen.findByRole("alert")).toHaveTextContent("Could not read the case from infoSoud.");
        vi.mocked(api.listCourtCases).mockResolvedValue([{ ...reread, new_count: 0 }]);
        await userEvent.click(check);
        expect(await within(screen.getByRole("dialog")).findByText("Vydání rozhodnutí")).toBeInTheDocument();
        expect(api.markCourtCaseSeen).toHaveBeenCalledWith("cc1");
        expect(screen.getByText("New")).toBeInTheDocument();

        await userEvent.click(check);
        await waitFor(() => expect(api.refreshCourtCase).toHaveBeenCalledTimes(3));
        expect(api.markCourtCaseSeen).toHaveBeenCalledTimes(1);
    });

    it("stops following a case after asking", async () => {
        vi.mocked(api.disconnectCourtCase).mockRejectedValueOnce(new Error("offline")).mockResolvedValue();
        show();
        await userEvent.click(await within(cases()).findByRole("button", { name: /16 C 220\/2020/ }));
        await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
        expect(screen.getByText("Stop following this case?")).toBeInTheDocument();
        await userEvent.click(screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!);
        expect(await screen.findByRole("alert")).toHaveTextContent("Could not disconnect the court case.");

        vi.mocked(api.listCourtCases).mockResolvedValue([]);
        await userEvent.click(screen.getByRole("button", { name: "Disconnect" }));
        await userEvent.click(screen.getAllByRole("button", { name: "Disconnect" }).at(-1)!);
        expect(await within(cases()).findByText(/No court case connected/)).toBeInTheDocument();
        expect(api.disconnectCourtCase).toHaveBeenCalledWith("cc1");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("starts a deadline from a case, in the case's folder", async () => {
        vi.mocked(api.listCourtCases).mockResolvedValue([courtCase({ folder_id: "f1", folder_name: "Odvolání" })]);
        vi.mocked(api.createDeadline).mockResolvedValue(deadline({ id: "new", title: "Vyjádření" }));
        show();
        await userEvent.click(await within(cases()).findByRole("button", { name: /16 C 220\/2020/ }));
        await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Add deadline" }));
        await userEvent.type(screen.getByLabelText("Name"), "Vyjádření");
        fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2027-01-10" } });
        await userEvent.click(screen.getByRole("button", { name: "Add" }));
        await waitFor(() =>
            expect(api.createDeadline).toHaveBeenCalledWith("p1", expect.objectContaining({ folder_id: "f1" })),
        );
    });

    it("says where a case stands when infoSoud has nothing to show", async () => {
        vi.mocked(api.listCourtCases).mockResolvedValue([
            courtCase({ id: "gone", case_number: "1 C 1/2020", last_error: "not_found", source_valid_at: null, url: "", state: null, subject: null }),
            courtCase({ id: "fresh", case_number: "2 C 2/2026", last_checked_at: null, events: [] }),
            courtCase({ id: "empty", case_number: "3 C 3/2026", events: [], can_edit: false }),
        ]);
        show();
        expect(await within(cases()).findByText("infoSoud no longer has this case")).toBeInTheDocument();
        expect(within(cases()).getByText("Waiting for the first read")).toBeInTheDocument();
        expect(within(cases()).getByText("No events yet")).toBeInTheDocument();

        await userEvent.click(within(cases()).getByRole("button", { name: /1 C 1\/2020/ }));
        expect(screen.getByRole("alert")).toHaveTextContent(/no longer has this case at this court/);
        expect(screen.queryByRole("link")).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Close" }));

        await userEvent.click(within(cases()).getByRole("button", { name: /2 C 2\/2026/ }));
        expect(screen.getByText("The case will be read from infoSoud shortly.")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Close" }));

        await userEvent.click(within(cases()).getByRole("button", { name: /3 C 3\/2026/ }));
        expect(screen.getByText("infoSoud lists no events for this case.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Check now" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "Disconnect" })).not.toBeInTheDocument();
    });

    it("connects a case by its number and court", async () => {
        const connected = courtCase({ id: "cc9", case_number: "21 C 87/2026" });
        vi.mocked(api.listCourtCases).mockResolvedValue([]);
        vi.mocked(api.connectCourtCase)
            .mockRejectedValueOnce(new api.MikeApiError({ message: "infoSoud has no such case at that court.", status: 404 }))
            .mockResolvedValue(connected);
        show();
        await userEvent.click(await screen.findByRole("button", { name: "Connect court case" }));

        const connect = screen.getByRole("button", { name: "Connect" });
        await userEvent.type(screen.getByLabelText("Case number"), "21 C 87/2026");
        expect(connect).toBeDisabled();
        const court = screen.getByRole("combobox", { name: "Court" });
        expect(await screen.findByRole("option", { name: "Nejvyšší soud" })).toBeInTheDocument();
        await userEvent.type(court, "zzz");
        expect(screen.getByText("No court matches")).toBeInTheDocument();
        await userEvent.clear(court);
        // Found without diacritics, and Enter takes the only match.
        await userEvent.type(court, "okresni breclav{Enter}");
        expect(court).toHaveValue("Okresní soud v Břeclavi");
        expect(screen.getByText("Court chosen")).toBeInTheDocument();
        // Typing again lets go of the choice.
        await userEvent.type(court, "x");
        expect(connect).toBeDisabled();
        await userEvent.clear(court);
        await userEvent.type(court, "brn");
        await userEvent.click(screen.getByRole("button", { name: "Krajský soud v Brně" }));

        vi.mocked(api.listCourtCases).mockResolvedValue([connected]);
        await userEvent.click(connect);
        expect(await screen.findByRole("alert")).toHaveTextContent("infoSoud has no such case at that court.");
        await userEvent.click(connect);
        await waitFor(() =>
            expect(api.connectCourtCase).toHaveBeenLastCalledWith({
                projectId: "p1",
                caseNumber: "21 C 87/2026",
                court: "KSJIMBM",
                folderId: null,
            }),
        );
        // The connected case opens, and the list is read again for what came with it.
        expect(await screen.findByRole("region", { name: "Course of proceedings" })).toBeInTheDocument();
        expect(api.listCourtCases).toHaveBeenCalledTimes(2);
    });

    it("says when the courts cannot be listed", async () => {
        vi.mocked(api.listInfosoudCourts).mockRejectedValue(new Error("offline"));
        show();
        await userEvent.click(await screen.findByRole("button", { name: "Connect court case" }));
        expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the list of courts.");
    });
});
