import { describe, expect, it } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import {
  createDeadline,
  deleteDeadline,
  isCalendarDate,
  listDeadlines,
  syncHearingDeadlines,
  updateDeadline,
} from "../deadlines.service";

const OWNER = "11111111-1111-4111-8111-111111111111";
const VIEWER = "33333333-3333-4333-8333-333333333333";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_PROJECT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const FOLDER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CASE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function world() {
  return tableDb({
    projects: [
      { id: PROJECT, user_id: OWNER, org_id: null, visibility: "private", archived_at: null, name: "Novák v. Stavby Morava" },
      { id: OTHER_PROJECT, user_id: OWNER, org_id: null, visibility: "private", archived_at: null, name: "GDPR audit" },
    ],
    project_subfolders: [{ id: FOLDER, project_id: PROJECT, name: "Odvolání" }],
    project_deadlines: [],
    org_members: [],
    project_access_grants: [{ project_id: PROJECT, email: "viewer@example.com", role: "viewer" }],
  });
}

const add = (db: ReturnType<typeof world>["db"], body: Record<string, unknown>) =>
  createDeadline(db, { userId: OWNER, body: { project_id: PROJECT, title: "Odvolání", due_on: "2026-12-20", ...body } });

describe("a deadline", () => {
  it("is added to a project or one of its folders and listed earliest first", async () => {
    const { db } = world();
    expect(await add(db, { title: "  Vyjádření k žalobě ", due_on: "2027-01-10", folder_id: FOLDER, note: " podat datovkou " })).toMatchObject({
      ok: true,
      data: {
        project_id: PROJECT,
        project_name: "Novák v. Stavby Morava",
        folder_id: FOLDER,
        folder_name: "Odvolání",
        kind: "deadline",
        title: "Vyjádření k žalobě",
        due_on: "2027-01-10",
        due_time: null,
        note: "podat datovkou",
        can_edit: true,
      },
    });
    await add(db, { due_on: "2026-12-20", due_time: "14:00" });
    await add(db, { due_on: "2026-12-20" });
    await createDeadline(db, { userId: OWNER, body: { project_id: OTHER_PROJECT, title: "Zpráva klientovi", due_on: "2026-12-15" } });

    const all = await listDeadlines(db, { userId: OWNER });
    expect(all.ok && all.data.map((row) => [row.due_on, row.due_time, row.project_name])).toEqual([
      ["2026-12-15", null, "GDPR audit"],
      ["2026-12-20", null, "Novák v. Stavby Morava"],
      ["2026-12-20", "14:00", "Novák v. Stavby Morava"],
      ["2027-01-10", null, "Novák v. Stavby Morava"],
    ]);
    const one = await listDeadlines(db, { userId: OWNER, projectId: OTHER_PROJECT });
    expect(one.ok && one.data.map((row) => row.title)).toEqual(["Zpráva klientovi"]);
    expect(all.ok && "source_key" in all.data[0]).toBe(false);
  });

  it.each([
    [{ title: "   " }],
    [{ title: "x".repeat(301) }],
    [{ due_on: "2026-02-30" }],
    [{ due_on: "20. 12. 2026" }],
    [{ due_time: "25:00" }],
    [{ note: "x".repeat(2001) }],
    [{ folder_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }],
    [{ folder_id: 7 }],
  ])("is refused with %j", async (body) => {
    const { db, tables } = world();
    expect(await add(db, body)).toMatchObject({ ok: false, kind: "validation" });
    expect(tables.project_deadlines).toEqual([]);
  });

  it("is completed, reopened, changed and deleted", async () => {
    const { db, tables } = world();
    const made = await add(db, {});
    if (!made.ok) throw new Error("create failed");
    const id = made.data.id;
    const change = (body: Record<string, unknown>) => updateDeadline(db, { userId: OWNER, deadlineId: id, body });

    expect(await change({ completed: true })).toMatchObject({ ok: true, data: { completed_at: expect.any(String) } });
    expect(tables.project_deadlines[0].completed_by).toBe(OWNER);
    expect((await listDeadlines(db, { userId: OWNER })).ok && (await listDeadlines(db, { userId: OWNER }))).toMatchObject({ data: [] });
    expect(await listDeadlines(db, { userId: OWNER, includeCompleted: true })).toMatchObject({ data: [{ id }] });
    expect(await change({ completed: false })).toMatchObject({ ok: true, data: { completed_at: null } });

    expect(await change({ title: "Dovolání", due_on: "2027-03-01", due_time: "09:00", note: "", folder_id: FOLDER })).toMatchObject({
      ok: true,
      data: { title: "Dovolání", due_on: "2027-03-01", due_time: "09:00", note: null, folder_name: "Odvolání" },
    });
    expect(await change({ due_time: "", folder_id: null })).toMatchObject({ ok: true, data: { due_time: null, folder_id: null } });
    expect(await change({})).toMatchObject({ ok: true, data: { title: "Dovolání" } });
    for (const body of [{ title: "" }, { due_on: "x" }, { due_time: "9" }, { completed: "yes" }, { folder_id: "x" }, { note: "x".repeat(2001) }])
      expect(await change(body)).toMatchObject({ ok: false, kind: "validation" });

    expect(await deleteDeadline(db, { userId: OWNER, deadlineId: id })).toEqual({ ok: true, data: null });
    expect(tables.project_deadlines).toEqual([]);
    expect(await deleteDeadline(db, { userId: OWNER, deadlineId: id })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await change({ title: "x" })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await updateDeadline(db, { userId: OWNER, deadlineId: "nonsense", body: {} })).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("is read-only for a viewer and does not exist for a stranger", async () => {
    const { db } = world();
    const made = await add(db, {});
    if (!made.ok) throw new Error("create failed");
    const viewer = { userId: VIEWER, userEmail: "viewer@example.com" };

    expect(await listDeadlines(db, viewer)).toMatchObject({ ok: true, data: [{ id: made.data.id, can_edit: false }] });
    expect(await createDeadline(db, { ...viewer, body: { project_id: PROJECT, title: "x", due_on: "2026-12-20" } })).toMatchObject({ ok: false, kind: "forbidden" });
    expect(await updateDeadline(db, { ...viewer, deadlineId: made.data.id, body: { completed: true } })).toMatchObject({ ok: false, kind: "forbidden" });
    expect(await deleteDeadline(db, { ...viewer, deadlineId: made.data.id })).toMatchObject({ ok: false, kind: "forbidden" });

    expect(await listDeadlines(db, { userId: STRANGER })).toEqual({ ok: true, data: [] });
    expect(await listDeadlines(db, { userId: STRANGER, projectId: PROJECT })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await listDeadlines(db, { userId: OWNER, projectId: "nonsense" })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await createDeadline(db, { userId: STRANGER, body: { project_id: PROJECT, title: "x", due_on: "2026-12-20" } })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await updateDeadline(db, { userId: STRANGER, deadlineId: made.data.id, body: { completed: true } })).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("leaves out archived projects and other workspaces", async () => {
    const { db, tables } = world();
    await add(db, {});
    expect(await listDeadlines(db, { userId: OWNER, workspace: "personal" })).toMatchObject({ data: [{ title: "Odvolání" }] });
    expect(await listDeadlines(db, { userId: OWNER, workspace: "ffffffff-ffff-4fff-8fff-ffffffffffff" })).toEqual({ ok: true, data: [] });
    tables.projects[0].archived_at = "2026-12-01T00:00:00Z";
    expect(await listDeadlines(db, { userId: OWNER })).toEqual({ ok: true, data: [] });
  });

  it("knows a calendar date", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2027-2-9")).toBe(false);
    expect(isCalendarDate(20270209)).toBe(false);
  });
});

describe("a hearing from infoSoud", () => {
  const sync = (db: ReturnType<typeof world>["db"], hearings: Parameters<typeof syncHearingDeadlines>[1]["hearings"]) =>
    syncHearingDeadlines(db, { courtCaseId: CASE, projectId: PROJECT, folderId: FOLDER, hearings, today: "2026-12-09" });
  const hearing = (overrides = {}) => ({
    sourceKey: "NAR_JED:12", title: "Jednání, 16 C 220/2020", dueOn: "2027-01-15", dueTime: "09:30", note: "Okresní soud Břeclav, č.dv. 120", ...overrides,
  });

  it("is added once, moved with the court and removed when it is cancelled", async () => {
    const { db, tables } = world();
    expect(await sync(db, [hearing()])).toEqual({ added: 1, moved: 0, removed: 0 });
    expect(await sync(db, [hearing()])).toEqual({ added: 0, moved: 0, removed: 0 });
    expect(tables.project_deadlines).toEqual([
      expect.objectContaining({ kind: "hearing", folder_id: FOLDER, court_case_id: CASE, source_key: "NAR_JED:12", due_on: "2027-01-15", due_time: "09:30" }),
    ]);

    // A note a person wrote stays when the court moves the hearing.
    tables.project_deadlines[0].note = "vzít plnou moc";
    expect(await sync(db, [hearing({ dueOn: "2027-02-02", dueTime: null })])).toEqual({ added: 0, moved: 1, removed: 0 });
    expect(tables.project_deadlines[0]).toMatchObject({ due_on: "2027-02-02", due_time: null, note: "vzít plnou moc" });

    expect(await sync(db, [hearing({ dueOn: "not a date" })])).toEqual({ added: 0, moved: 0, removed: 0 });
    expect(await sync(db, [])).toEqual({ added: 0, moved: 0, removed: 1 });
    expect(tables.project_deadlines).toEqual([]);
  });

  it("is kept once it has passed or been completed", async () => {
    const { db, tables } = world();
    await sync(db, [hearing({ sourceKey: "NAR_JED:1", dueOn: "2026-12-01" }), hearing({ sourceKey: "NAR_JED:2" })]);
    tables.project_deadlines[1].completed_at = "2026-12-08T10:00:00Z";
    expect(await sync(db, [hearing({ sourceKey: "NAR_JED:2", dueOn: "2027-03-03" })])).toEqual({ added: 0, moved: 0, removed: 0 });
    expect(tables.project_deadlines.map((row) => row.due_on)).toEqual(["2026-12-01", "2027-01-15"]);
  });

  it("leaves the open list on the day after it took place", async () => {
    const { db } = world();
    await sync(db, [hearing({ dueOn: "2026-12-09" })]);
    await add(db, { due_on: "2026-12-01" });
    const openOn = async (now: string, includeCompleted = false) => {
      const listed = await listDeadlines(db, { userId: OWNER, includeCompleted, now: new Date(now) });
      return listed.ok && listed.data.map((row) => row.kind);
    };
    // Prague is an hour ahead of UTC in December: 23:30 UTC is already the 10th there.
    expect(await openOn("2026-12-09T21:30:00Z")).toEqual(["deadline", "hearing"]);
    expect(await openOn("2026-12-09T23:30:00Z")).toEqual(["deadline"]);
    expect(await openOn("2026-12-09T23:30:00Z", true)).toEqual(["deadline", "hearing"]);
  });

  it("can be completed and noted on, but its date is the court's", async () => {
    const { db, tables } = world();
    await sync(db, [hearing()]);
    const id = tables.project_deadlines[0].id as string;
    const change = (body: Record<string, unknown>) => updateDeadline(db, { userId: OWNER, deadlineId: id, body });

    expect(await change({ due_on: "2027-05-05" })).toMatchObject({ ok: false, kind: "conflict" });
    expect(await change({ title: "Moje" })).toMatchObject({ ok: false, kind: "conflict" });
    expect(await change({ note: "vzít spis" })).toMatchObject({ ok: true, data: { note: "vzít spis" } });
    expect(await deleteDeadline(db, { userId: OWNER, deadlineId: id })).toMatchObject({ ok: false, kind: "conflict" });
    expect(await change({ completed: true })).toMatchObject({ ok: true });
    expect(await deleteDeadline(db, { userId: OWNER, deadlineId: id })).toEqual({ ok: true, data: null });
  });
});
