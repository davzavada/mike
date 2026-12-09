import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    connectCourtCase,
    createDeadline,
    deleteDeadline,
    disconnectCourtCase,
    listCourtCases,
    listDeadlines,
    listInfosoudCourts,
    markCourtCaseSeen,
    refreshCourtCase,
    updateDeadline,
} from "./mikeApi";

const fetchMock = vi.fn();
const id = "one/two?three";
const encoded = "one%2Ftwo%3Fthree";
const input = { title: "Odvolání", due_on: "2026-12-20", due_time: null, note: null, folder_id: "f1" };

function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("Deadline and court-case API requests", () => {
    it.each([
        {
            name: "deadlines of everything the caller can open",
            call: () => listDeadlines(),
            url: "/api/deadlines",
            method: "GET",
            body: undefined,
            answer: { deadlines: [{ id: "dl1" }] },
            result: [{ id: "dl1" }],
        },
        {
            name: "deadlines of one project in one workspace",
            call: () => listDeadlines({ projectId: "p/1", workspace: "org a" }),
            url: "/api/deadlines?project_id=p%2F1&workspace=org+a",
            method: "GET",
            body: undefined,
            answer: { deadlines: [] },
            result: [],
        },
        {
            name: "a new deadline",
            call: () => createDeadline("p1", input),
            url: "/api/deadlines",
            method: "POST",
            body: { project_id: "p1", ...input },
            answer: { id: "dl1" },
            result: { id: "dl1" },
        },
        {
            name: "a completed deadline",
            call: () => updateDeadline(id, { completed: true }),
            url: `/api/deadlines/${encoded}`,
            method: "PATCH",
            body: { completed: true },
            answer: { id },
            result: { id },
        },
        {
            name: "court cases of a workspace",
            call: () => listCourtCases({ workspace: "personal" }),
            url: "/api/court-cases?workspace=personal",
            method: "GET",
            body: undefined,
            answer: { court_cases: [{ id: "cc1" }] },
            result: [{ id: "cc1" }],
        },
        {
            name: "the courts",
            call: () => listInfosoudCourts(),
            url: "/api/court-cases/courts",
            method: "GET",
            body: undefined,
            answer: { courts: [{ code: "NS", name: "Nejvyšší soud" }] },
            result: [{ code: "NS", name: "Nejvyšší soud" }],
        },
        {
            name: "a connected case",
            call: () =>
                connectCourtCase({ projectId: "p1", caseNumber: "16 C 220/2020", court: "OSJIMBV", folderId: null }),
            url: "/api/court-cases",
            method: "POST",
            body: { project_id: "p1", case_number: "16 C 220/2020", court: "OSJIMBV", folder_id: null },
            answer: { id: "cc1" },
            result: { id: "cc1" },
        },
        {
            name: "a re-read",
            call: () => refreshCourtCase(id),
            url: `/api/court-cases/${encoded}/refresh`,
            method: "POST",
            body: undefined,
            answer: { id },
            result: { id },
        },
        {
            name: "a case looked at",
            call: () => markCourtCaseSeen(id),
            url: `/api/court-cases/${encoded}/seen`,
            method: "POST",
            body: undefined,
            answer: { id },
            result: { id },
        },
    ])("sends $name", async ({ call, url, method, body, answer, result }) => {
        fetchMock.mockResolvedValueOnce(json(answer));
        await expect(call()).resolves.toEqual(result);
        const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
        expect(calledUrl).toBe(url);
        expect(init?.method ?? "GET").toBe(method);
        expect(init?.body ? JSON.parse(init.body as string) : undefined).toEqual(body);
    });

    it.each([
        { name: "a deadline", call: () => deleteDeadline(id), url: `/api/deadlines/${encoded}` },
        { name: "a court case", call: () => disconnectCourtCase(id), url: `/api/court-cases/${encoded}` },
    ])("deletes $name", async ({ call, url }) => {
        fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
        await expect(call()).resolves.toBeUndefined();
        const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(calledUrl).toBe(url);
        expect(init.method).toBe("DELETE");
    });

    it("passes the abort signal of a list on", async () => {
        const controller = new AbortController();
        fetchMock.mockImplementation(async () => json({ deadlines: [], court_cases: [], courts: [] }));
        await listDeadlines(undefined, controller.signal);
        await listCourtCases(undefined, controller.signal);
        await listInfosoudCourts(controller.signal);
        for (const [, init] of fetchMock.mock.calls as [string, RequestInit][])
            expect(init.signal).toBe(controller.signal);
    });
});
