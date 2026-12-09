// Following a project's court cases in infoSoud.
//
// A case is one spisová značka at one court, connected to a project and,
// optionally, to one of its folders. The backend keeps the last „Průběh
// řízení“ it read; every morning it reads the case again (the courts export
// overnight) and compares: an event that was not there, or whose date or
// cancellation changed, is news, shown to each person until they have looked.
// A hearing ahead becomes a deadline, and a case a higher court opens for an
// appeal is followed too, as a case of its own.
//
// What infoSoud does not say is when a decision was delivered, so no deadline
// to appeal can be read from it: a new decision is reported as news and the
// person sets the deadline themselves.

import { pragueClock } from "../../lib/pragueClock";
import { syncHearingDeadlines, type HearingDeadline } from "../deadlines/deadlines.service";
import { selectInBatches } from "../../lib/batchedQuery";
import { enqueueDbJob } from "../../lib/dbq/enqueue";
import type { DbJob } from "../../lib/dbq/types";
import { DOCUMENT_EDIT_FORBIDDEN } from "../../lib/permissions";
import {
  checkProjectWriteAccess,
  loadFolderNames,
  loadProjectEditRights,
  loadProjectItemScope,
  resolveProjectFolder,
} from "../../lib/projectItems";
import {
  failure,
  internalFailure,
  ok,
  type ServiceFailure,
  type ServiceResult,
} from "../../lib/serviceResult";
import type { Db } from "../../lib/supabase";
import { isUuid } from "../../lib/uuid";
import type { WorkspaceFilter } from "../../lib/workspace";
import {
  InfosoudError,
  caseUrl,
  detailPlan,
  eventKey,
  formatCaseNumber,
  isoOfCzechDate,
  parseCaseNumber,
  readInfosoudCase,
  resolveCourt,
  courtRefCode,
  courtRefName,
  timeOfCzechDate,
  type InfosoudAttribute,
  type InfosoudCaseNumber,
  type InfosoudCourtRef,
  type InfosoudEvent,
  type InfosoudFetch,
} from "./courtCases.infosoud";

/** An event of the „Průběh řízení“ as it is stored with its case. */
export type StoredEvent = {
  /** 'CODE:order' — the same event on every read. */
  key: string;
  code: string;
  label: string;
  order: number;
  /** ISO date. */
  date: string;
  cancelled: boolean;
  other?: { case_number: string; court_name: string; court_code: string };
  attributes?: InfosoudAttribute[];
  /** When the backend first read the event, or last read it changed. */
  seen_at: string;
};

export type CourtCaseRow = {
  id: string;
  project_id: string;
  folder_id: string | null;
  user_id: string | null;
  parent_case_id: string | null;
  court_code: string;
  court_name: string;
  senate: number;
  register: string;
  number: number;
  year: number;
  case_number: string;
  state: string | null;
  state_since: string | null;
  subject: string | null;
  events: StoredEvent[];
  source_valid_at: string | null;
  baseline_at: string | null;
  last_checked_at: string | null;
  last_changed_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type CourtCaseEventView = StoredEvent & { is_new: boolean };

export type CourtCaseView = {
  id: string;
  project_id: string;
  project_name: string;
  folder_id: string | null;
  folder_name: string | null;
  parent_case_id: string | null;
  court_code: string;
  court_name: string;
  case_number: string;
  state: string | null;
  state_since: string | null;
  subject: string | null;
  /** The case's page on infosoud.gov.cz. */
  url: string;
  /** Newest first. */
  events: CourtCaseEventView[];
  /** Events the caller has not looked at yet. */
  new_count: number;
  next_hearing: { date: string; time: string | null; room: string | null; kind: string | null } | null;
  /** The day the case ended with legal force, unless it was reopened after. */
  legal_force_on: string | null;
  source_valid_at: string | null;
  last_checked_at: string | null;
  last_changed_at: string | null;
  last_error: string | null;
  created_at: string;
  can_edit: boolean;
};

const COLUMNS =
  "id, project_id, folder_id, user_id, parent_case_id, court_code, court_name, senate, register, number, year, case_number, state, state_since, subject, events, source_valid_at, baseline_at, last_checked_at, last_changed_at, last_error, created_at, updated_at";

const NOT_FOUND = "Court case not found";
const PROJECT_NOT_FOUND = "Project not found";
const CASE_NUMBER_DETAIL =
  "That is not a case number infoSoud can look up. Write it as the court does, for example 16 C 220/2020.";
const COURT_DETAIL = "Choose the court the case is at.";
const FOLDER_DETAIL = "That folder is not in this project.";
const NO_SUCH_CASE_DETAIL =
  "infoSoud has no such case at that court. Check the senate number, the register and the court.";
const UNAVAILABLE_DETAIL = "infoSoud is not answering. Try again in a moment.";
const ALREADY_CONNECTED_DETAIL = "This case is already connected to the project.";

/** The courts read at most this often by the morning run. */
export const REFRESH_AFTER_MS = 20 * 60 * 60 * 1000;
/** The courts export overnight; the morning run waits until this hour in Prague. */
export const REFRESH_FROM_HOUR = 5;
const REFRESH_BATCH = 500;
export const COURT_CASE_REFRESH_JOB = "court_case.refresh";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/* ─────────────────────────── reading the events ─────────────────────────── */

function attribute(event: { attributes?: InfosoudAttribute[] }, code: string): string | undefined {
  return event.attributes?.find((item) => item.code === code)?.value;
}

/**
 * The events just read, each with the time it became what it is: an event
 * that was stored the same keeps its time, a new one and one whose date or
 * cancellation changed get `now`. `changed` names those. A detail that was
 * not read again keeps the attributes stored before. Oldest first. Pure.
 */
export function mergeEvents(
  previous: readonly StoredEvent[],
  fresh: readonly InfosoudEvent[],
  now: string,
): { events: StoredEvent[]; changed: string[] } {
  const before = new Map(previous.map((event) => [event.key, event]));
  const changed: string[] = [];
  const events = fresh.map((event): StoredEvent => {
    const key = eventKey(event);
    const old = before.get(key);
    const same = !!old && old.date === event.date && old.cancelled === event.cancelled;
    if (!same) changed.push(key);
    const attributes = event.attributes ?? old?.attributes;
    return {
      key,
      code: event.code,
      label: event.label,
      order: event.order,
      date: event.date,
      cancelled: event.cancelled,
      ...(event.other
        ? { other: { case_number: event.other.caseNumber, court_name: event.other.court, court_code: event.other.courtCode } }
        : {}),
      ...(attributes ? { attributes } : {}),
      seen_at: same ? old.seen_at : now,
    };
  });
  events.sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
  return { events, changed };
}

/** The hearings not cancelled, on `today` or later, earliest first. Pure. */
export function hearingsAhead(
  events: readonly StoredEvent[],
  today: string,
): Array<{ key: string; date: string; time: string | null; room: string | null; kind: string | null }> {
  return events
    .filter((event) => event.code === "NAR_JED" && !event.cancelled && attribute(event, "JED_ZRUS") !== "Ano")
    .map((event) => {
      const start = attribute(event, "JED_D_ZAC");
      return {
        key: event.key,
        date: isoOfCzechDate(start) ?? event.date,
        time: timeOfCzechDate(start) ?? null,
        room: attribute(event, "JED_SIN") ?? null,
        kind: attribute(event, "JED_DRUH") ?? null,
      };
    })
    .filter((hearing) => hearing.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
}

/** The last „pravomocné ukončení věci“, unless the case came back to life after it. Pure. */
export function legalForceOn(events: readonly StoredEvent[]): string | null {
  const live = events.filter((event) => !event.cancelled);
  const dates = live.filter((event) => event.code === "ST_VEC_PUK").map((event) => event.date).sort();
  const last = dates[dates.length - 1];
  if (!last) return null;
  return live.some((event) => event.code === "ST_VEC_OBZ" && event.date > last) ? null : last;
}

function caseNumberOf(row: Pick<CourtCaseRow, "senate" | "register" | "number" | "year">): InfosoudCaseNumber {
  return { senate: row.senate, register: row.register, number: row.number, year: row.year };
}

function courtRefOf(row: Pick<CourtCaseRow, "court_code" | "register">): InfosoudCourtRef {
  return resolveCourt(row.court_code, row.register);
}

function toView(
  row: CourtCaseRow,
  context: {
    names: Map<string, string>;
    folders: Map<string, string>;
    seenAt: string | undefined;
    canEdit: boolean;
    today: string;
  },
): CourtCaseView {
  // News is what was read after the first read and after the caller last looked.
  const since = [row.baseline_at, context.seenAt].filter((value): value is string => !!value).sort().pop();
  const events = (Array.isArray(row.events) ? row.events : []).map((event) => ({
    ...event,
    is_new: !!since && Date.parse(event.seen_at) > Date.parse(since),
  }));
  let url = "";
  try {
    url = caseUrl(caseNumberOf(row), courtRefOf(row));
  } catch {
    // A court code this build does not know: the case still lists, without a link.
  }
  return {
    id: row.id,
    project_id: row.project_id,
    project_name: context.names.get(row.project_id) ?? "",
    folder_id: row.folder_id,
    folder_name: row.folder_id ? (context.folders.get(row.folder_id) ?? null) : null,
    parent_case_id: row.parent_case_id,
    court_code: row.court_code,
    court_name: row.court_name,
    case_number: row.case_number,
    state: row.state,
    state_since: row.state_since,
    subject: row.subject,
    url,
    events: [...events].reverse(),
    new_count: events.filter((event) => event.is_new).length,
    next_hearing: (() => {
      const [next] = hearingsAhead(events, context.today);
      return next ? { date: next.date, time: next.time, room: next.room, kind: next.kind } : null;
    })(),
    legal_force_on: legalForceOn(events),
    source_valid_at: row.source_valid_at,
    last_checked_at: row.last_checked_at,
    last_changed_at: row.last_changed_at,
    last_error: row.last_error,
    created_at: row.created_at,
    can_edit: context.canEdit,
  };
}

/* ──────────────────────────────── refreshing ────────────────────────────── */

export type RefreshOutcome =
  | { ok: true; changed: number; followed: string[] }
  | { ok: false; reason: "gone" | "not_found" | "input" | "unavailable" | "drift" };

/**
 * Read one case from infoSoud and store what changed. The detail of the
 * telling events is read the first time and whenever the table of events
 * changed; a morning with no news costs one request. A lookup infoSoud
 * cannot answer is recorded on the case (`last_error`) and is not thrown:
 * the next run tries again. Database errors throw.
 */
export async function refreshCourtCase(
  db: Db,
  courtCaseId: string,
  options: { now?: Date; fetcher?: InfosoudFetch } = {},
): Promise<RefreshOutcome> {
  const now = options.now ?? new Date();
  const stamp = now.toISOString();
  const { data, error } = await db.from("project_court_cases").select(COLUMNS).eq("id", courtCaseId).maybeSingle();
  if (error) throw error;
  if (!data) return { ok: false, reason: "gone" };
  const row = data as CourtCaseRow;
  const previous = Array.isArray(row.events) ? row.events : [];
  const cn = caseNumberOf(row);

  let merged: { events: StoredEvent[]; changed: string[] };
  let read;
  try {
    const ref = courtRefOf(row);
    read = await readInfosoudCase(cn, ref, {
      fetcher: options.fetcher,
      details: (events) =>
        !row.baseline_at || mergeEvents(previous, events, stamp).changed.length > 0 ? detailPlan(events, cn, now) : [],
    });
    merged = mergeEvents(previous, read.events, stamp);
  } catch (thrown) {
    if (!(thrown instanceof InfosoudError)) throw thrown;
    // A case infoSoud does not have is asked for again tomorrow; an outage, at the next run.
    const settled = thrown.kind === "not_found" || thrown.kind === "input";
    const update = await db
      .from("project_court_cases")
      .update({ last_error: thrown.kind, ...(settled ? { last_checked_at: stamp } : {}), updated_at: stamp })
      .eq("id", row.id);
    if (update.error) throw update.error;
    return { ok: false, reason: thrown.kind };
  }

  const start = merged.events.find((event) => event.code === "ZAHAJ_RIZ");
  const first = !row.baseline_at;
  const update = await db
    .from("project_court_cases")
    .update({
      court_name: read.court,
      state: read.state ?? null,
      state_since: read.stateSince ?? null,
      subject: (start && attribute(start, "PREDM_RIZ")) ?? row.subject,
      events: merged.events,
      source_valid_at: read.validAt ?? null,
      baseline_at: row.baseline_at ?? stamp,
      last_checked_at: stamp,
      ...(merged.changed.length > 0 && !first ? { last_changed_at: stamp } : {}),
      last_error: null,
      updated_at: stamp,
    })
    .eq("id", row.id);
  if (update.error) throw update.error;

  const { day } = pragueClock(now);
  const hearings: HearingDeadline[] = hearingsAhead(merged.events, day).map((hearing) => ({
    sourceKey: hearing.key,
    title: `${hearing.kind ?? "Jednání"}, ${row.case_number}`,
    dueOn: hearing.date,
    dueTime: hearing.time,
    note: hearing.room ? `${row.court_name}, ${hearing.room}` : row.court_name,
  }));
  await syncHearingDeadlines(db, {
    courtCaseId: row.id,
    projectId: row.project_id,
    folderId: row.folder_id,
    hearings,
    today: day,
  });

  const followed = await followOtherCourts(db, row, merged.events);
  return { ok: true, changed: first ? 0 : merged.changed.length, followed };
}

/** The id of the project's row for that značka at that court, if it follows it. */
async function findCourtCase(
  db: Db,
  projectId: string,
  cn: InfosoudCaseNumber,
  courtCode: string,
): Promise<string | null> {
  const { data, error } = await db
    .from("project_court_cases")
    .select("id")
    .eq("project_id", projectId)
    .eq("court_code", courtCode)
    .eq("register", cn.register)
    .eq("senate", cn.senate)
    .eq("number", cn.number)
    .eq("year", cn.year)
    .maybeSingle();
  if (error) throw error;
  return (data as { id?: string } | null)?.id ?? null;
}

/**
 * Connect the cases other courts opened for this one (odvolání, dovolání) to
 * the same project and folder, unless they are followed already. Returns the
 * ids of the cases added and queues their first read.
 */
async function followOtherCourts(db: Db, row: CourtCaseRow, events: readonly StoredEvent[]): Promise<string[]> {
  const added: string[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (!event.other || event.cancelled) continue;
    let cn: InfosoudCaseNumber;
    let ref: InfosoudCourtRef;
    try {
      cn = parseCaseNumber(event.other.case_number);
      ref = resolveCourt(event.other.court_code, cn.register);
    } catch {
      continue;
    }
    const identity = `${courtRefCode(ref)}:${cn.register}:${cn.senate}:${cn.number}:${cn.year}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    if (await findCourtCase(db, row.project_id, cn, courtRefCode(ref))) continue;
    const inserted = await db
      .from("project_court_cases")
      .insert({
        project_id: row.project_id,
        folder_id: row.folder_id,
        user_id: row.user_id,
        parent_case_id: row.id,
        court_code: courtRefCode(ref),
        court_name: courtRefName(ref),
        senate: cn.senate,
        register: cn.register,
        number: cn.number,
        year: cn.year,
        case_number: formatCaseNumber(cn),
      })
      .select("id")
      .maybeSingle();
    if (inserted.error) {
      // 23505: the project follows that case already.
      if ((inserted.error as { code?: string }).code === "23505") continue;
      throw inserted.error;
    }
    const id = (inserted.data as { id?: string } | null)?.id;
    if (!id) continue;
    added.push(id);
    await enqueueCourtCaseRefresh(db, id);
  }
  return added;
}

async function enqueueCourtCaseRefresh(db: Db, courtCaseId: string): Promise<void> {
  await enqueueDbJob(db, {
    kind: COURT_CASE_REFRESH_JOB,
    payload: { courtCaseId },
    dedupeKey: `${COURT_CASE_REFRESH_JOB}:${courtCaseId}`,
    maxAttempts: 3,
  });
}

/** The job behind the morning run: one case read again. */
export async function handleCourtCaseRefresh(db: Db, job: DbJob): Promise<Record<string, unknown>> {
  const courtCaseId = typeof job.payload.courtCaseId === "string" ? job.payload.courtCaseId : "";
  if (!isUuid(courtCaseId)) return { skipped: "no_case" };
  const outcome = await refreshCourtCase(db, courtCaseId);
  return outcome.ok ? { changed: outcome.changed, followed: outcome.followed.length } : { skipped: outcome.reason };
}

/**
 * Queue a read of every case not read since yesterday morning. Called on a
 * timer by the worker; does nothing before the courts' overnight export is
 * in. One live job per case, so overlapping runs and several replicas
 * collapse into a single read. Returns how many cases were queued.
 */
export async function enqueueDueCourtCaseRefreshes(db: Db, now: Date = new Date()): Promise<number> {
  if (pragueClock(now).hour < REFRESH_FROM_HOUR) return 0;
  const before = new Date(now.getTime() - REFRESH_AFTER_MS).toISOString();
  // Two reads instead of one `or`: never read, then read longest ago.
  const [unread, stale] = await Promise.all([
    db.from("project_court_cases").select("id").is("last_checked_at", null).limit(REFRESH_BATCH),
    db
      .from("project_court_cases")
      .select("id")
      .lt("last_checked_at", before)
      .order("last_checked_at", { ascending: true })
      .limit(REFRESH_BATCH),
  ]);
  if (unread.error) throw unread.error;
  if (stale.error) throw stale.error;
  const rows = [...((unread.data ?? []) as { id: string }[]), ...((stale.data ?? []) as { id: string }[])].slice(
    0,
    REFRESH_BATCH,
  );
  for (const row of rows) await enqueueCourtCaseRefresh(db, row.id);
  return rows.length;
}

/* ───────────────────────────── the HTTP surface ─────────────────────────── */

async function viewsOf(
  db: Db,
  rows: CourtCaseRow[],
  args: { userId: string; userEmail?: string | null; names: Map<string, string>; now?: Date },
): Promise<CourtCaseView[]> {
  const [folders, rights, reads] = await Promise.all([
    loadFolderNames(db, rows.map((row) => row.folder_id)),
    loadProjectEditRights(db, args.userId, args.userEmail, rows.map((row) => row.project_id)),
    selectInBatches<{ court_case_id: string; seen_at: string }>("court case reads", rows.map((row) => row.id), (batch) =>
      db.from("project_court_case_reads").select("court_case_id, seen_at").eq("user_id", args.userId).in("court_case_id", batch),
    ),
  ]);
  const seen = new Map(reads.map((read) => [read.court_case_id, read.seen_at]));
  const today = pragueClock(args.now ?? new Date()).day;
  return rows.map((row) =>
    toView(row, {
      names: args.names,
      folders,
      seenAt: seen.get(row.id),
      canEdit: rights.get(row.project_id) ?? false,
      today,
    }),
  );
}

/** The cases of one project, or of every project the caller can open in the workspace. */
export async function listCourtCases(
  db: Db,
  args: { userId: string; userEmail?: string | null; projectId?: string; workspace?: WorkspaceFilter; now?: Date },
): Promise<ServiceResult<CourtCaseView[]>> {
  try {
    const scope = await loadProjectItemScope(db, args);
    if (!scope.ok) return failure("not_found", PROJECT_NOT_FOUND);
    const rows = await selectInBatches<CourtCaseRow>("court cases read", scope.names.keys(), (batch) =>
      db.from("project_court_cases").select(COLUMNS).in("project_id", batch),
    );
    rows.sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    return ok(await viewsOf(db, rows, { ...args, names: scope.names }));
  } catch (error) {
    return internalFailure(error);
  }
}

async function viewOf(
  db: Db,
  courtCaseId: string,
  args: { userId: string; userEmail?: string | null; now?: Date },
): Promise<ServiceResult<CourtCaseView>> {
  const { data, error } = await db.from("project_court_cases").select(COLUMNS).eq("id", courtCaseId).maybeSingle();
  if (error) return internalFailure(error);
  if (!data) return failure("not_found", NOT_FOUND);
  const row = data as CourtCaseRow;
  const { data: project } = await db.from("projects").select("name").eq("id", row.project_id).maybeSingle();
  const names = new Map([[row.project_id, (project as { name?: string } | null)?.name ?? ""]]);
  const [view] = await viewsOf(db, [row], { ...args, names });
  return ok(view);
}

function infosoudFailure(reason: string): ServiceFailure {
  if (reason === "not_found") return failure("not_found", NO_SUCH_CASE_DETAIL);
  if (reason === "input") return failure("validation", CASE_NUMBER_DETAIL);
  return failure("unavailable", UNAVAILABLE_DETAIL);
}

/**
 * Connect a case to a project: the značka and the court are checked against
 * infoSoud before anything is stored, so a case that does not exist is
 * refused instead of being followed in vain.
 */
export async function connectCourtCase(
  db: Db,
  args: { userId: string; userEmail?: string | null; body: unknown; now?: Date; fetcher?: InfosoudFetch },
): Promise<ServiceResult<CourtCaseView>> {
  const body = asRecord(args.body);
  const projectId = typeof body.project_id === "string" ? body.project_id : "";
  try {
    const access = await checkProjectWriteAccess(db, projectId, args.userId, args.userEmail);
    if (!access.ok)
      return access.kind === "forbidden"
        ? failure("forbidden", DOCUMENT_EDIT_FORBIDDEN)
        : failure("not_found", PROJECT_NOT_FOUND);

    let cn: InfosoudCaseNumber;
    try {
      cn = parseCaseNumber(typeof body.case_number === "string" ? body.case_number : "", args.now);
    } catch {
      return failure("validation", CASE_NUMBER_DETAIL);
    }
    let ref: InfosoudCourtRef;
    try {
      ref = resolveCourt(typeof body.court === "string" ? body.court : "", cn.register);
    } catch {
      return failure("validation", COURT_DETAIL);
    }
    const folder = await resolveProjectFolder(db, projectId, body.folder_id);
    if (!folder.ok) return failure("validation", FOLDER_DETAIL);
    if (await findCourtCase(db, projectId, cn, courtRefCode(ref)))
      return failure("conflict", ALREADY_CONNECTED_DETAIL);

    const { data, error } = await db
      .from("project_court_cases")
      .insert({
        project_id: projectId,
        folder_id: folder.folderId,
        user_id: args.userId,
        court_code: courtRefCode(ref),
        court_name: courtRefName(ref),
        senate: cn.senate,
        register: cn.register,
        number: cn.number,
        year: cn.year,
        case_number: formatCaseNumber(cn),
      })
      .select("id")
      .maybeSingle();
    if (error) {
      if ((error as { code?: string }).code === "23505") return failure("conflict", ALREADY_CONNECTED_DETAIL);
      return internalFailure(error);
    }
    const id = (data as { id?: string } | null)?.id;
    if (!id) return internalFailure(new Error("court case insert returned no row"));

    const outcome = await refreshCourtCase(db, id, { now: args.now, fetcher: args.fetcher });
    if (!outcome.ok) {
      // Nothing was read: a case infoSoud does not have is not kept.
      const removed = await db.from("project_court_cases").delete().eq("id", id);
      if (removed.error) return internalFailure(removed.error);
      return infosoudFailure(outcome.reason);
    }
    return viewOf(db, id, args);
  } catch (error) {
    return internalFailure(error);
  }
}

type Located = { ok: true; row: CourtCaseRow } | { ok: false; failure: ServiceFailure };

async function locate(
  db: Db,
  args: { userId: string; userEmail?: string | null; courtCaseId: string },
  write: boolean,
): Promise<Located> {
  if (!isUuid(args.courtCaseId)) return { ok: false, failure: failure("not_found", NOT_FOUND) };
  const { data, error } = await db.from("project_court_cases").select(COLUMNS).eq("id", args.courtCaseId).maybeSingle();
  if (error) return { ok: false, failure: internalFailure(error) };
  if (!data) return { ok: false, failure: failure("not_found", NOT_FOUND) };
  const row = data as CourtCaseRow;
  if (!write) {
    const scope = await loadProjectItemScope(db, { ...args, projectId: row.project_id });
    return scope.ok ? { ok: true, row } : { ok: false, failure: failure("not_found", NOT_FOUND) };
  }
  const access = await checkProjectWriteAccess(db, row.project_id, args.userId, args.userEmail);
  if (!access.ok)
    return {
      ok: false,
      failure:
        access.kind === "forbidden" ? failure("forbidden", DOCUMENT_EDIT_FORBIDDEN) : failure("not_found", NOT_FOUND),
    };
  return { ok: true, row };
}

/** Read the case from infoSoud now, without waiting for the morning run. */
export async function refreshCourtCaseNow(
  db: Db,
  args: { userId: string; userEmail?: string | null; courtCaseId: string; now?: Date; fetcher?: InfosoudFetch },
): Promise<ServiceResult<CourtCaseView>> {
  try {
    const located = await locate(db, args, true);
    if (!located.ok) return located.failure;
    const outcome = await refreshCourtCase(db, located.row.id, { now: args.now, fetcher: args.fetcher });
    if (!outcome.ok && outcome.reason !== "not_found" && outcome.reason !== "input")
      return outcome.reason === "gone" ? failure("not_found", NOT_FOUND) : infosoudFailure(outcome.reason);
    return viewOf(db, located.row.id, args);
  } catch (error) {
    return internalFailure(error);
  }
}

/** The caller has looked at the case: what it holds now is no longer news to them. */
export async function markCourtCaseSeen(
  db: Db,
  args: { userId: string; userEmail?: string | null; courtCaseId: string; now?: Date },
): Promise<ServiceResult<CourtCaseView>> {
  try {
    const located = await locate(db, args, false);
    if (!located.ok) return located.failure;
    const { error } = await db
      .from("project_court_case_reads")
      .upsert(
        { court_case_id: located.row.id, user_id: args.userId, seen_at: (args.now ?? new Date()).toISOString() },
        { onConflict: "court_case_id,user_id" },
      );
    if (error) return internalFailure(error);
    return viewOf(db, located.row.id, args);
  } catch (error) {
    return internalFailure(error);
  }
}

/** Stop following a case. Its hearings and the cases followed from it go with it. */
export async function disconnectCourtCase(
  db: Db,
  args: { userId: string; userEmail?: string | null; courtCaseId: string },
): Promise<ServiceResult<null>> {
  try {
    const located = await locate(db, args, true);
    if (!located.ok) return located.failure;
    const { error } = await db.from("project_court_cases").delete().eq("id", located.row.id);
    if (error) return internalFailure(error);
    return ok(null);
  } catch (error) {
    return internalFailure(error);
  }
}
