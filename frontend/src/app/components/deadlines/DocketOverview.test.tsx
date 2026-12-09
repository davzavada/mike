import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDocketStore } from "@/app/lib/docketStore";
import * as api from "@/app/lib/mikeApi";
import { resetCourtsCache } from "./ConnectCourtCaseModal";
import { DocketOverview } from "./DocketOverview";
import { DueWording } from "./DocketRows";
import { folderOptions } from "./docketTarget";
import { courtCase, dayFromNow, deadline } from "./__tests__/docketTestKit";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    listDeadlines: vi.fn(),
    listCourtCases: vi.fn(),
    listProjects: vi.fn(),
    getProject: vi.fn(),
    listInfosoudCourts: vi.fn(),
}));

const deadlines = () => screen.getByRole("region", { name: "Deadlines" });
const cases = () => screen.getByRole("region", { name: "Court proceedings" });
const folder = (id: string, name: string, parent: string | null = null) => ({
    id, project_id: "p2", user_id: "u1", name, parent_folder_id: parent, created_at: "", updated_at: "",
});

beforeEach(() => {
    resetDocketStore();
    resetCourtsCache();
    vi.clearAllMocks();
    // The page header measures its actions against the viewport.
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    vi.mocked(api.listDeadlines).mockResolvedValue([
        deadline({ id: "late", title: "Zpráva klientovi", project_name: "GDPR audit", due_on: dayFromNow(-1) }),
        deadline({ folder_name: "Spis", note: "podat datovkou" }),
    ]);
    vi.mocked(api.listCourtCases).mockResolvedValue([
        courtCase({ id: "quiet", case_number: "26 Cdo 1840/2026", court_name: "Nejvyšší soud", project_name: "Nájem Karlín" }),
        courtCase({ id: "appeal", parent_case_id: "cc1", case_number: "15 Co 123/2026", court_name: "Krajský soud v Brně" }),
        courtCase({ new_count: 2, next_hearing: { date: dayFromNow(12), time: null, room: null, kind: null } }),
        courtCase({ id: "orphan", parent_case_id: "gone", case_number: "9 C 9/2026" }),
    ]);
    vi.mocked(api.listProjects).mockResolvedValue([
        { id: "p2", name: "GDPR audit" },
        { id: "p1", name: "Novák v. Stavby" },
    ] as never);
    vi.mocked(api.getProject).mockResolvedValue({ id: "p2", folders: [folder("f1", "Podklady")] } as never);
    vi.mocked(api.listInfosoudCourts).mockResolvedValue([]);
});

describe("the Deadlines page", () => {
    it("lists every project's deadlines with the project's name", async () => {
        render(<DocketOverview />);
        const rows = await within(deadlines()).findAllByRole("listitem");
        expect(rows).toHaveLength(2);
        expect(within(rows[0]).getByText("GDPR audit")).toBeInTheDocument();
        expect(within(rows[0]).getByText("Overdue since yesterday")).toHaveAttribute("data-urgency", "overdue");
        expect(within(rows[1]).getByText("Novák v. Stavby")).toBeInTheDocument();
        expect(within(rows[1]).getByText("Spis")).toBeInTheDocument();
        expect(within(rows[1]).getByText("podat datovkou")).toBeInTheDocument();
    });

    it("puts a case with news first and an appeal under the case it came from", async () => {
        render(<DocketOverview />);
        const rows = await within(cases()).findAllByRole("listitem");
        expect(rows.map((row) => within(row).getByText(/\d+ C(do|o)? \d+\/\d+/).textContent)).toEqual([
            "16 C 220/2020",
            "15 Co 123/2026",
            "26 Cdo 1840/2026",
            "9 C 9/2026",
        ]);
        expect(within(rows[0]).getByText("2 new")).toBeInTheDocument();
        expect(within(rows[0]).getByText("Hearing")).toBeInTheDocument();
        expect(within(rows[2]).getByText("Nájem Karlín")).toBeInTheDocument();
    });

    it("explains itself while there is nothing to list", async () => {
        vi.mocked(api.listDeadlines).mockResolvedValue([]);
        vi.mocked(api.listCourtCases).mockResolvedValue([]);
        render(<DocketOverview />);
        expect(await screen.findByText("No open deadlines")).toBeInTheDocument();
        expect(screen.getByText("No court case connected")).toBeInTheDocument();

        await userEvent.click(within(cases()).getByRole("button", { name: "Connect court case" }));
        expect(await screen.findByLabelText("Case number")).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
        await userEvent.click(within(deadlines()).getByRole("button", { name: "Add deadline" }));
        expect(screen.getByLabelText("Name")).toBeInTheDocument();
    });

    it("offers another try when the lists cannot be read", async () => {
        vi.mocked(api.listCourtCases).mockRejectedValueOnce(new Error("offline"));
        render(<DocketOverview />);
        expect(await screen.findAllByText("Could not load")).toHaveLength(2);
        await userEvent.click(screen.getAllByRole("button", { name: "Retry" })[1]);
        expect(await within(cases()).findByText("16 C 220/2020")).toBeInTheDocument();
    });

    it("asks which project a new deadline belongs to", async () => {
        render(<DocketOverview />);
        await within(deadlines()).findAllByRole("listitem");
        await userEvent.click(screen.getAllByRole("button", { name: "Add deadline" })[0]);
        const dialog = screen.getByRole("dialog");
        await waitFor(() => expect(api.listProjects).toHaveBeenCalledWith({ workspace: undefined }));
        expect(within(dialog).getByText("Choose a project")).toBeInTheDocument();
        // Nothing can be added until a project is chosen.
        await userEvent.type(screen.getByLabelText("Name"), "Odvolání");
        expect(within(dialog).getByRole("button", { name: "Add" })).toBeDisabled();
        expect(api.getProject).not.toHaveBeenCalled();
    });

    it("still opens the dialog when the projects cannot be listed", async () => {
        vi.mocked(api.listProjects).mockRejectedValue(new Error("offline"));
        render(<DocketOverview />);
        await within(deadlines()).findAllByRole("listitem");
        await userEvent.click(screen.getAllByRole("button", { name: "Add deadline" })[0]);
        expect(await screen.findByLabelText("Name")).toBeInTheDocument();
    });

    it("reads the folders of a deadline's project when it is opened", async () => {
        vi.mocked(api.getProject).mockRejectedValueOnce(new Error("offline"));
        render(<DocketOverview />);
        await userEvent.click(await screen.findByRole("button", { name: /Zpráva klientovi/ }));
        await waitFor(() => expect(api.getProject).toHaveBeenCalledWith("p1"));
        expect(api.listProjects).not.toHaveBeenCalled();
        await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

        await userEvent.click(screen.getByRole("button", { name: /Zpráva klientovi/ }));
        await waitFor(() => expect(api.getProject).toHaveBeenCalledTimes(2));
    });
});

describe("how far a deadline is", () => {
    it.each([
        [0, "Today"],
        [1, "Tomorrow"],
        [5, "In 5 days"],
        [-1, "Overdue since yesterday"],
        [-4, "Overdue by 4 days"],
    ])("%i days reads “%s”", (days, wording) => {
        const view = render(<DueWording days={days} />);
        expect(view.container).toHaveTextContent(wording);
    });
});

describe("the folders a deadline can be filed under", () => {
    it("are named with the folders above them, after the whole project", () => {
        const looped = [folder("a", "A", "b"), folder("b", "B", "a")];
        expect(
            folderOptions([
                folder("f2", "Znalecké posudky", "f1"),
                folder("f1", "Přílohy"),
                folder("f3", "Korespondence", "missing"),
            ]).map((option) => (typeof option === "string" ? option : option.label)),
        ).toEqual(["Whole project", "Korespondence", "Přílohy", "Přílohy / Znalecké posudky"]);
        // A loop read mid-move ends instead of hanging.
        expect(folderOptions(looped)).toHaveLength(3);
    });
});
