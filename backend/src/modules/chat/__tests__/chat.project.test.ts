import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../../lib/supabase";
import { checkProjectAccess } from "../../../lib/access";
import { getAccessibleChat } from "../chat.access";
import { moveChatToProject } from "../chat.project";

vi.mock("../chat.access", () => ({ getAccessibleChat: vi.fn() }));
vi.mock("../../../lib/access", () => ({ checkProjectAccess: vi.fn() }));

const ARGS = { chatId: "chat-1", projectId: "project-1", userId: "u1", userEmail: "u1@example.com" };

function database({ grants = 0, updated = { id: "chat-1" } as unknown, grantError = null as unknown, updateError = null as unknown } = {}) {
    const grantQuery = {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        in: vi.fn().mockReturnThis(),
        then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ count: grants, error: grantError }).then(resolve),
    };
    const chatQuery = {
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        is: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: updated, error: updateError }),
    };
    const db = {
        from: vi.fn((table: string) => (table === "chat_access_grants" ? grantQuery : chatQuery)),
    } as unknown as Db;
    return { db, grantQuery, chatQuery };
}

function chat(overrides: Record<string, unknown> = {}, projectRole = "owner") {
    vi.mocked(getAccessibleChat).mockResolvedValue({
        ok: true,
        chat: { id: "chat-1", project_id: null, user_id: "u1", org_id: null, title: "T", model: null, reasoning_level: null, ...overrides },
        isCreator: true,
        projectRole: projectRole as never,
    });
}

function project(orgId: string | null = null, projectRole = "editor") {
    vi.mocked(checkProjectAccess).mockResolvedValue({
        ok: true,
        isCreator: false,
        orgRole: null,
        projectRole: projectRole as never,
        project: { id: "project-1", user_id: "someone", org_id: orgId },
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    chat();
    project();
});

describe("moving a chat into a project", () => {
    it("sets the project, only while the chat is still standalone", async () => {
        const { db, chatQuery } = database();
        expect(await moveChatToProject(db, ARGS)).toEqual({ ok: true, data: { project_id: "project-1" } });
        expect(chatQuery.update).toHaveBeenCalledWith({ project_id: "project-1" });
        expect(chatQuery.eq).toHaveBeenCalledWith("id", "chat-1");
        expect(chatQuery.is).toHaveBeenCalledWith("project_id", null);
    });

    it("hides a chat the caller cannot see", async () => {
        vi.mocked(getAccessibleChat).mockResolvedValue({ ok: false });
        expect(await moveChatToProject(database().db, ARGS)).toMatchObject({ ok: false, kind: "not_found" });
    });

    it("refuses a chat already in a project", async () => {
        chat({ project_id: "other" });
        expect(await moveChatToProject(database().db, ARGS)).toMatchObject({ ok: false, kind: "conflict" });
    });

    it("lets only the person who started the chat move it", async () => {
        chat({ user_id: "someone-else" });
        expect(await moveChatToProject(database().db, ARGS)).toMatchObject({ ok: false, kind: "forbidden" });
        chat({}, "editor");
        expect(await moveChatToProject(database().db, ARGS)).toMatchObject({ ok: false, kind: "forbidden" });
    });

    it("needs write access to the project, and the project to be visible", async () => {
        project(null, "viewer");
        expect(await moveChatToProject(database().db, ARGS)).toMatchObject({ ok: false, kind: "forbidden" });
        vi.mocked(checkProjectAccess).mockResolvedValue({ ok: false });
        expect(await moveChatToProject(database().db, ARGS)).toMatchObject({ ok: false, kind: "not_found" });
    });

    it("keeps a chat in its own workspace", async () => {
        project("org-1");
        const { db, chatQuery } = database();
        expect(await moveChatToProject(db, ARGS)).toMatchObject({ ok: false, kind: "conflict" });
        expect(chatQuery.update).not.toHaveBeenCalled();
    });

    it("refuses a chat shared directly with someone, so they do not lose it silently", async () => {
        const { db, grantQuery, chatQuery } = database({ grants: 1 });
        expect(await moveChatToProject(db, ARGS)).toMatchObject({ ok: false, kind: "conflict" });
        expect(grantQuery.in).toHaveBeenCalledWith("role", ["editor", "viewer"]);
        expect(chatQuery.update).not.toHaveBeenCalled();
    });

    it("reports a lost race as a conflict and a database failure as an error", async () => {
        expect(await moveChatToProject(database({ updated: null }).db, ARGS)).toMatchObject({ ok: false, kind: "conflict" });
        expect(await moveChatToProject(database({ updateError: { message: "down" } }).db, ARGS)).toMatchObject({ ok: false, kind: "error" });
        expect(await moveChatToProject(database({ grantError: { message: "down" } }).db, ARGS)).toMatchObject({ ok: false, kind: "error" });
    });
});
