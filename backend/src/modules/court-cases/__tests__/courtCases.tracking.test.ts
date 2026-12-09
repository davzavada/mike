import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import { resetInfosoudPacing } from "../courtCases.infosoud";
import {
  connectCourtCase,
  disconnectCourtCase,
  enqueueDueCourtCaseRefreshes,
  handleCourtCaseRefresh,
  hearingsAhead,
  legalForceOn,
  listCourtCases,
  markCourtCaseSeen,
  mergeEvents,
  refreshCourtCase,
  refreshCourtCaseNow,
  type StoredEvent,
} from "../courtCases.tracking";
import { pragueClock } from "../../../lib/pragueClock";
import { listedEvent, recorded, replay } from "./infosoudTestKit";

vi.mock("../../../lib/dbq/driver", () => ({ redisEnabled: () => false }));

const OWNER = "11111111-1111-4111-8111-111111111111";
const STRANGER = "22222222-2222-4222-8222-222222222222";
const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FOLDER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const MONDAY = new Date("2026-12-07T07:00:00Z");
const TUESDAY = new Date("2026-12-08T07:00:00Z");
const WEDNESDAY = new Date("2026-12-09T07:00:00Z");

function world() {
  return tableDb(
    {
      projects: [{ id: PROJECT, user_id: OWNER, org_id: null, visibility: "private", archived_at: null, name: "Novák v. Stavby Morava" }],
      project_subfolders: [{ id: FOLDER, project_id: PROJECT, name: "Odvolání" }],
      project_court_cases: [],
      project_court_case_reads: [],
      project_deadlines: [],
      db_jobs: [],
      org_members: [],
      project_access_grants: [],
    },
    { cascade: { project_court_cases: [["project_deadlines", "court_case_id"], ["project_court_case_reads", "court_case_id"], ["project_court_cases", "parent_case_id"]] } },
  );
}

const connect = (db: ReturnType<typeof world>["db"], fetcher: ReturnType<typeof replay>["fetcher"], body: Record<string, unknown> = {}) =>
  connectCourtCase(db, {
    userId: OWNER,
    body: { project_id: PROJECT, case_number: "16 C 220/2020", court: "OSJIMBV", ...body },
    now: MONDAY,
    fetcher,
  });

beforeEach(() => resetInfosoudPacing(0));

describe("comparing two reads", () => {
  const stored = (overrides: Partial<StoredEvent>): StoredEvent => ({
    key: "VYD_ROZH:14", code: "VYD_ROZH", label: "Vydání rozhodnutí", order: 14, date: "2021-09-27", cancelled: false, seen_at: "2026-12-01T06:00:00.000Z", ...overrides,
  });
  const fresh = (overrides: Record<string, unknown> = {}) => ({
    code: "VYD_ROZH", label: "Vydání rozhodnutí", order: 14, date: "2021-09-27", cancelled: false, ...overrides,
  });

  it("keeps the time of an event that stayed the same, and its details", () => {
    const attributes = [{ code: "ROZH_DR_RO", label: "Druh rozhodnutí", value: "Rozsudek" }];
    const { events, changed } = mergeEvents([stored({ attributes })], [fresh()], "2026-12-09T06:00:00.000Z");
    expect(changed).toEqual([]);
    expect(events).toEqual([stored({ attributes })]);
  });

  it("marks a new event, a moved one and a cancelled one", () => {
    const now = "2026-12-09T06:00:00.000Z";
    expect(mergeEvents([], [fresh()], now).changed).toEqual(["VYD_ROZH:14"]);
    expect(mergeEvents([stored({})], [fresh({ date: "2021-10-01" })], now)).toMatchObject({
      changed: ["VYD_ROZH:14"],
      events: [{ date: "2021-10-01", seen_at: now }],
    });
    expect(mergeEvents([stored({})], [fresh({ cancelled: true })], now).changed).toEqual(["VYD_ROZH:14"]);
  });

  it("orders the events by their date and drops one the court removed", () => {
    const { events } = mergeEvents(
      [stored({}), stored({ key: "NAR_JED:3", code: "NAR_JED", order: 3 })],
      [fresh({ code: "POD_OP_PR", order: 19, date: "2021-11-01" }), fresh()],
      "2026-12-09T06:00:00.000Z",
    );
    expect(events.map((event) => event.key)).toEqual(["VYD_ROZH:14", "POD_OP_PR:19"]);
  });

  it("reads the hearings ahead with their hour and room, without the cancelled ones", () => {
    const hearing = (order: number, date: string, extra: Partial<StoredEvent> = {}): StoredEvent =>
      stored({ key: `NAR_JED:${order}`, code: "NAR_JED", order, date, ...extra });
    const events = [
      hearing(1, "2026-11-01"),
      hearing(2, "2027-01-15", {
        attributes: [
          { code: "JED_D_ZAC", label: "Začátek jednání", value: "15.01.2027 9:30" },
          { code: "JED_SIN", label: "Jednací síň", value: "č. dv. 12" },
          { code: "JED_DRUH", label: "Druh jednání", value: "Jednání" },
        ],
      }),
      hearing(3, "2027-01-10", { cancelled: true }),
      hearing(4, "2027-02-01", { attributes: [{ code: "JED_ZRUS", label: "Jednání zrušeno", value: "Ano" }] }),
    ];
    expect(hearingsAhead(events, "2026-12-09")).toEqual([
      { key: "NAR_JED:2", date: "2027-01-15", time: "09:30", room: "č. dv. 12", kind: "Jednání" },
    ]);
  });

  it("reads legal force unless the case came back to life", () => {
    const force = stored({ key: "ST_VEC_PUK:38", code: "ST_VEC_PUK", order: 38, date: "2022-09-14" });
    expect(legalForceOn([stored({})])).toBeNull();
    expect(legalForceOn([force])).toBe("2022-09-14");
    expect(legalForceOn([force, stored({ key: "ST_VEC_OBZ:40", code: "ST_VEC_OBZ", order: 40, date: "2023-01-05" })])).toBeNull();
  });

  it("tells the day and the hour in Prague", () => {
    expect(pragueClock(new Date("2026-12-08T23:30:00Z"))).toEqual({ day: "2026-12-09", hour: 0 });
    expect(pragueClock(new Date("2026-07-01T03:10:00Z"))).toEqual({ day: "2026-07-01", hour: 5 });
  });
});

describe("connecting a case", () => {
  it("stores the first read, shows nothing as new and follows the appeal court", async () => {
    const { db, tables } = world();
    const { fetcher } = replay(recorded("breclav-16C220-2020"));
    const result = await connect(db, fetcher, { folder_id: FOLDER });

    expect(result).toMatchObject({
      ok: true,
      data: {
        project_name: "Novák v. Stavby Morava",
        folder_name: "Odvolání",
        court_code: "OSJIMBV",
        court_name: "Okresní soud Břeclav",
        case_number: "16 C 220/2020",
        state: "Odškrtnutá - evidenčně ukončená věc",
        subject: "39.740 Kč s příslušenstvím",
        legal_force_on: "2022-09-14",
        new_count: 0,
        next_hearing: null,
        last_error: null,
        can_edit: true,
      },
    });
    if (!result.ok) return;
    expect(result.data.events).toHaveLength(13);
    expect(result.data.events[0]).toMatchObject({ code: "ST_VEC_ODS", date: "2022-09-15", is_new: false });
    expect(result.data.url).toContain("okresniSoud=OSJIMBV");

    // 28 Co 207/2021 at the Krajský soud v Brně, in the same folder, waiting for its first read.
    expect(tables.project_court_cases).toHaveLength(2);
    expect(tables.project_court_cases[1]).toMatchObject({
      project_id: PROJECT,
      folder_id: FOLDER,
      parent_case_id: result.data.id,
      court_code: "KSJIMBM",
      case_number: "28 Co 207/2021",
    });
    expect(tables.db_jobs).toEqual([
      expect.objectContaining({
        kind: "court_case.refresh",
        payload: { courtCaseId: tables.project_court_cases[1].id },
        dedupe_key: `court_case.refresh:${tables.project_court_cases[1].id}`,
      }),
    ]);
  });

  it.each([
    [{ case_number: "2 As 15/2024" }, "validation"],
    [{ court: "Okresní soud v Atlantidě" }, "validation"],
    [{ folder_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }, "validation"],
    [{ project_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }, "not_found"],
  ])("refuses %j before asking infoSoud", async (body, kind) => {
    const { db, tables } = world();
    const { fetcher, calls } = replay(recorded("breclav-16C220-2020"));
    expect(await connect(db, fetcher, body)).toMatchObject({ ok: false, kind });
    expect(calls).toEqual([]);
    expect(tables.project_court_cases).toEqual([]);
  });

  it("does not keep a case infoSoud does not have", async () => {
    const { db, tables } = world();
    const { fetcher } = replay(recorded("neexistuje-16C330-2026"));
    expect(await connect(db, fetcher, { case_number: "16 C 330/2026" })).toMatchObject({ ok: false, kind: "not_found" });
    expect(tables.project_court_cases).toEqual([]);
  });

  it("does not keep a case when infoSoud is down", async () => {
    const { db, tables } = world();
    expect(await connect(db, async () => new Response("", { status: 503 }))).toMatchObject({ ok: false, kind: "unavailable" });
    expect(tables.project_court_cases).toEqual([]);
  });

  it("refuses the same case twice, and somebody who cannot open the project", async () => {
    const { db } = world();
    const { fetcher } = replay(recorded("breclav-16C220-2020"));
    expect((await connect(db, fetcher)).ok).toBe(true);
    expect(await connect(db, fetcher)).toMatchObject({ ok: false, kind: "conflict" });
    expect(
      await connectCourtCase(db, { userId: STRANGER, body: { project_id: PROJECT, case_number: "16 C 220/2020", court: "OSJIMBV" }, fetcher }),
    ).toMatchObject({ ok: false, kind: "not_found" });
  });
});

describe("the morning read", () => {
  async function connected() {
    const made = world();
    const first = replay(recorded("breclav-16C220-2020"));
    const result = await connect(made.db, first.fetcher);
    if (!result.ok) throw new Error("connect failed");
    return { ...made, id: result.data.id };
  }

  it("costs one request when nothing changed", async () => {
    const { db, id, tables } = await connected();
    const { fetcher, calls } = replay(recorded("breclav-16C220-2020"));
    expect(await refreshCourtCase(db, id, { now: TUESDAY, fetcher })).toEqual({ ok: true, changed: 0, followed: [] });
    expect(calls).toHaveLength(1);
    expect(tables.project_court_cases[0]).toMatchObject({ last_checked_at: TUESDAY.toISOString(), last_error: null });
    expect(tables.project_court_cases[0].last_changed_at).toBeUndefined();
  });

  it("shows a new event to each person until they have looked", async () => {
    const { db, id, tables } = await connected();
    const { fetcher } = replay(recorded("breclav-16C220-2020"), {
      events: (events) => [...events, listedEvent("VYD_ROZH", 41, "2026-12-07")],
    });
    expect(await refreshCourtCase(db, id, { now: TUESDAY, fetcher })).toMatchObject({ ok: true, changed: 1 });
    expect(tables.project_court_cases[0].last_changed_at).toBe(TUESDAY.toISOString());

    const listed = await listCourtCases(db, { userId: OWNER, projectId: PROJECT, now: WEDNESDAY });
    if (!listed.ok) throw new Error("list failed");
    const [main] = listed.data;
    expect(main.new_count).toBe(1);
    expect(main.events[0]).toMatchObject({ code: "VYD_ROZH", date: "2026-12-07", is_new: true });
    expect(main.events.filter((event) => event.is_new)).toHaveLength(1);

    const seen = await markCourtCaseSeen(db, { userId: OWNER, courtCaseId: id, now: WEDNESDAY });
    expect(seen).toMatchObject({ ok: true, data: { new_count: 0 } });
    // Looking twice keeps one row.
    await markCourtCaseSeen(db, { userId: OWNER, courtCaseId: id, now: WEDNESDAY });
    expect(tables.project_court_case_reads).toHaveLength(1);
  });

  it("puts a hearing ahead into the deadlines, moves it and removes it with the court", async () => {
    const { db, id, tables } = await connected();
    const recording = recorded("breclav-16C220-2020");
    const detail = (start: string) => ({
      path: "/udalost/vyhledej",
      body: { ...recording.requests[0].body, druhUdalosti: "NAR_JED", poradiUdalosti: "45" },
      status: 200,
      response: {
        typOrganizace: "os",
        atributy: [
          { typ: "JED_DRUH", hodnota: "Jednání" },
          { typ: "JED_SIN", hodnota: "č.dv. 120" },
          { typ: "JED_D_ZAC", hodnota: start },
        ],
      },
    });
    const withHearing = (date: string, start: string, extra: Record<string, unknown> = {}) =>
      replay(
        { requests: [...recording.requests, detail(start)] },
        { events: (events) => [...events, listedEvent("NAR_JED", 45, date, extra)] },
      ).fetcher;

    await refreshCourtCase(db, id, { now: TUESDAY, fetcher: withHearing("2027-01-15", "15.01.2027 09:30") });
    expect(tables.project_deadlines).toEqual([
      expect.objectContaining({
        project_id: PROJECT,
        kind: "hearing",
        title: "Jednání, 16 C 220/2020",
        due_on: "2027-01-15",
        due_time: "09:30",
        note: "Okresní soud Břeclav, č.dv. 120",
        court_case_id: id,
        source_key: "NAR_JED:45",
      }),
    ]);
    const listed = await listCourtCases(db, { userId: OWNER, projectId: PROJECT, now: WEDNESDAY });
    expect(listed).toMatchObject({
      ok: true,
      data: [{ next_hearing: { date: "2027-01-15", time: "09:30", room: "č.dv. 120", kind: "Jednání" } }, {}],
    });

    await refreshCourtCase(db, id, { now: WEDNESDAY, fetcher: withHearing("2027-02-02", "02.02.2027 13:00") });
    expect(tables.project_deadlines).toHaveLength(1);
    expect(tables.project_deadlines[0]).toMatchObject({ due_on: "2027-02-02", due_time: "13:00" });

    const later = new Date("2026-12-10T07:00:00Z");
    await refreshCourtCase(db, id, { now: later, fetcher: withHearing("2027-02-02", "02.02.2027 13:00", { zruseno: true }) });
    expect(tables.project_deadlines).toEqual([]);
  });

  it("records an outage and a vanished case without throwing", async () => {
    const { db, id, tables } = await connected();
    expect(
      await refreshCourtCase(db, id, { now: TUESDAY, fetcher: async () => new Response("", { status: 500 }) }),
    ).toEqual({ ok: false, reason: "unavailable" });
    // Not checked: the next run asks again.
    expect(tables.project_court_cases[0]).toMatchObject({ last_error: "unavailable", last_checked_at: MONDAY.toISOString() });
    expect(tables.project_court_cases[0].events).toHaveLength(13);

    const gone = replay(recorded("neexistuje-16C330-2026"), {});
    tables.project_court_cases[0].number = 330;
    tables.project_court_cases[0].year = 2026;
    expect(await refreshCourtCase(db, id, { now: TUESDAY, fetcher: gone.fetcher })).toEqual({ ok: false, reason: "not_found" });
    expect(tables.project_court_cases[0]).toMatchObject({ last_error: "not_found", last_checked_at: TUESDAY.toISOString() });

    expect(await refreshCourtCase(db, "dddddddd-dddd-4ddd-8ddd-dddddddddddd", { fetcher: gone.fetcher })).toEqual({ ok: false, reason: "gone" });
  });

  it("queues the cases not read since yesterday, once the night's export is in", async () => {
    const { db, tables } = await connected();
    tables.db_jobs.length = 0;
    // 03:30 in Prague: too early.
    expect(await enqueueDueCourtCaseRefreshes(db, new Date("2026-12-08T02:30:00Z"))).toBe(0);
    // Read at 08:00 on Monday; at 08:00 on Tuesday both the case and the one followed from it are due.
    expect(await enqueueDueCourtCaseRefreshes(db, new Date("2026-12-08T07:30:00Z"))).toBe(2);
    expect(tables.db_jobs.map((job) => job.kind)).toEqual(["court_case.refresh", "court_case.refresh"]);
    tables.db_jobs.length = 0;
    for (const row of tables.project_court_cases) row.last_checked_at = "2026-12-08T07:31:00.000Z";
    expect(await enqueueDueCourtCaseRefreshes(db, new Date("2026-12-08T12:00:00Z"))).toBe(0);
  });

  it("runs as a job, and skips a payload without a case", async () => {
    const { db } = await connected();
    const job = (payload: Record<string, unknown>) => ({ payload }) as never;
    expect(await handleCourtCaseRefresh(db, job({}))).toEqual({ skipped: "no_case" });
    expect(await handleCourtCaseRefresh(db, job({ courtCaseId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }))).toEqual({ skipped: "gone" });
  });
});

describe("what a person may do", () => {
  it("lists nothing of a project they cannot open, and changes nothing there", async () => {
    const { db, tables } = world();
    const { fetcher } = replay(recorded("breclav-16C220-2020"));
    const made = await connect(db, fetcher);
    if (!made.ok) throw new Error("connect failed");
    const id = made.data.id;

    expect(await listCourtCases(db, { userId: STRANGER, projectId: PROJECT })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await listCourtCases(db, { userId: STRANGER })).toEqual({ ok: true, data: [] });
    expect(await markCourtCaseSeen(db, { userId: STRANGER, courtCaseId: id })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await refreshCourtCaseNow(db, { userId: STRANGER, courtCaseId: id, fetcher })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await disconnectCourtCase(db, { userId: STRANGER, courtCaseId: id })).toMatchObject({ ok: false, kind: "not_found" });
    expect(await disconnectCourtCase(db, { userId: OWNER, courtCaseId: "nonsense" })).toMatchObject({ ok: false, kind: "not_found" });
    expect(tables.project_court_cases).toHaveLength(2);
  });

  it("reads a case again on request and stops following it with what came from it", async () => {
    const { db, tables } = world();
    const { fetcher } = replay(recorded("breclav-16C220-2020"));
    const made = await connect(db, fetcher);
    if (!made.ok) throw new Error("connect failed");

    const again = await refreshCourtCaseNow(db, { userId: OWNER, courtCaseId: made.data.id, now: TUESDAY, fetcher });
    expect(again).toMatchObject({ ok: true, data: { last_checked_at: TUESDAY.toISOString() } });
    expect(
      await refreshCourtCaseNow(db, { userId: OWNER, courtCaseId: made.data.id, fetcher: async () => new Response("", { status: 500 }) }),
    ).toMatchObject({ ok: false, kind: "unavailable" });

    const all = await listCourtCases(db, { userId: OWNER });
    expect(all).toMatchObject({ ok: true, data: [{ case_number: "16 C 220/2020" }, { case_number: "28 Co 207/2021", last_checked_at: undefined }] });

    expect(await disconnectCourtCase(db, { userId: OWNER, courtCaseId: made.data.id })).toEqual({ ok: true, data: null });
    expect(tables.project_court_cases).toEqual([]);
  });
});
