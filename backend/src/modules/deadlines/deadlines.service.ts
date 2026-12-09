// Business logic and data access for a project's deadlines.
//
// A deadline belongs to a project and, optionally, to one of its folders.
// Anybody who can open the project sees its deadlines; adding, changing,
// completing and deleting one needs the right to edit the project's content.
// A deadline of kind 'hearing' is written by the court-cases module from what
// infoSoud reports (syncHearingDeadlines): its date follows the court's
// record, so a person can complete it or note something on it, nothing else.
//
// Every function takes an explicit `db` plus request-derived primitives and
// returns a `ServiceResult`; none touches req/res.

import { pragueClock } from "../../lib/pragueClock";
import { selectInBatches } from "../../lib/batchedQuery";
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

export type DeadlineKind = "deadline" | "hearing";

export type DeadlineRow = {
  id: string;
  project_id: string;
  folder_id: string | null;
  user_id: string | null;
  kind: DeadlineKind;
  title: string;
  due_on: string;
  due_time: string | null;
  note: string | null;
  completed_at: string | null;
  completed_by: string | null;
  court_case_id: string | null;
  source_key: string | null;
  created_at: string;
  updated_at: string;
};

export type DeadlineView = Omit<DeadlineRow, "source_key" | "user_id" | "completed_by"> & {
  project_name: string;
  folder_name: string | null;
  can_edit: boolean;
};

const COLUMNS =
  "id, project_id, folder_id, user_id, kind, title, due_on, due_time, note, completed_at, completed_by, court_case_id, source_key, created_at, updated_at";

export const MAX_TITLE_LENGTH = 300;
export const MAX_NOTE_LENGTH = 2000;

const NOT_FOUND = "Deadline not found";
const PROJECT_NOT_FOUND = "Project not found";
const TITLE_DETAIL = `Give the deadline a name of at most ${MAX_TITLE_LENGTH} characters.`;
const DATE_DETAIL = "Give the deadline a date.";
const TIME_DETAIL = "Give the time as hours and minutes, for example 09:30.";
const NOTE_DETAIL = `A note can have at most ${MAX_NOTE_LENGTH} characters.`;
const FOLDER_DETAIL = "That folder is not in this project.";
const HEARING_DETAIL =
  "The date of a hearing follows the court's record in infoSoud and cannot be changed here.";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** 'YYYY-MM-DD' naming a day that exists. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isClockTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function toView(
  row: DeadlineRow,
  names: Map<string, string>,
  folders: Map<string, string>,
  canEdit: boolean,
): DeadlineView {
  const { source_key: _source, user_id: _user, completed_by: _by, ...rest } = row;
  return {
    ...rest,
    project_name: names.get(row.project_id) ?? "",
    folder_name: row.folder_id ? (folders.get(row.folder_id) ?? null) : null,
    can_edit: canEdit,
  };
}

/** Earliest first; a day's entries by their hour, those without one first. */
function byDueDate(a: DeadlineRow, b: DeadlineRow): number {
  return (
    a.due_on.localeCompare(b.due_on) ||
    (a.due_time ?? "").localeCompare(b.due_time ?? "") ||
    (a.created_at ?? "").localeCompare(b.created_at ?? "")
  );
}

/**
 * The deadlines of one project, or of every project the caller can open in
 * the workspace. Open ones only unless `includeCompleted`.
 */
export async function listDeadlines(
  db: Db,
  args: {
    userId: string;
    userEmail?: string | null;
    projectId?: string;
    workspace?: WorkspaceFilter;
    includeCompleted?: boolean;
    now?: Date;
  },
): Promise<ServiceResult<DeadlineView[]>> {
  try {
    const scope = await loadProjectItemScope(db, args);
    if (!scope.ok) return failure("not_found", PROJECT_NOT_FOUND);
    const rows = await selectInBatches<DeadlineRow>("deadlines read", scope.names.keys(), (batch) => {
      const query = db.from("project_deadlines").select(COLUMNS).in("project_id", batch);
      return args.includeCompleted ? query : query.is("completed_at", null);
    });
    const [folders, rights] = await Promise.all([
      loadFolderNames(db, rows.map((row) => row.folder_id)),
      loadProjectEditRights(db, args.userId, args.userEmail, rows.map((row) => row.project_id)),
    ]);
    // A hearing whose day has passed took place: it is nothing to act on,
    // and nobody is asked to tick it off.
    const today = pragueClock(args.now ?? new Date()).day;
    const open = args.includeCompleted
      ? rows
      : rows.filter((row) => row.kind !== "hearing" || row.due_on >= today);
    return ok(
      open
        .sort(byDueDate)
        .map((row) => toView(row, scope.names, folders, rights.get(row.project_id) ?? false)),
    );
  } catch (error) {
    return internalFailure(error);
  }
}

async function viewOf(db: Db, row: DeadlineRow): Promise<DeadlineView> {
  const [{ data: project }, folders] = await Promise.all([
    db.from("projects").select("name").eq("id", row.project_id).maybeSingle(),
    loadFolderNames(db, [row.folder_id]),
  ]);
  const names = new Map([[row.project_id, (project as { name?: string } | null)?.name ?? ""]]);
  return toView(row, names, folders, true);
}

export async function createDeadline(
  db: Db,
  args: { userId: string; userEmail?: string | null; body: unknown },
): Promise<ServiceResult<DeadlineView>> {
  const body = asRecord(args.body);
  const projectId = typeof body.project_id === "string" ? body.project_id : "";
  try {
    const access = await checkProjectWriteAccess(db, projectId, args.userId, args.userEmail);
    if (!access.ok)
      return access.kind === "forbidden"
        ? failure("forbidden", DOCUMENT_EDIT_FORBIDDEN)
        : failure("not_found", PROJECT_NOT_FOUND);

    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > MAX_TITLE_LENGTH) return failure("validation", TITLE_DETAIL);
    if (!isCalendarDate(body.due_on)) return failure("validation", DATE_DETAIL);
    const dueTime = body.due_time === undefined || body.due_time === "" ? null : body.due_time;
    if (dueTime !== null && !isClockTime(dueTime)) return failure("validation", TIME_DETAIL);
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;
    if (note && note.length > MAX_NOTE_LENGTH) return failure("validation", NOTE_DETAIL);
    const folder = await resolveProjectFolder(db, projectId, body.folder_id);
    if (!folder.ok) return failure("validation", FOLDER_DETAIL);

    const { data, error } = await db
      .from("project_deadlines")
      .insert({
        project_id: projectId,
        folder_id: folder.folderId,
        user_id: args.userId,
        kind: "deadline",
        title,
        due_on: body.due_on,
        due_time: dueTime,
        note,
      })
      .select(COLUMNS)
      .single();
    if (error || !data) return internalFailure(error ?? new Error("deadline insert returned no row"));
    return ok(await viewOf(db, data as DeadlineRow));
  } catch (error) {
    return internalFailure(error);
  }
}

type Located =
  | { ok: true; row: DeadlineRow }
  | { ok: false; failure: ServiceFailure };

/** The deadline, once the caller is known to be allowed to change it. */
async function locateForWrite(
  db: Db,
  args: { userId: string; userEmail?: string | null; deadlineId: string },
): Promise<Located> {
  if (!isUuid(args.deadlineId)) return { ok: false, failure: failure("not_found", NOT_FOUND) };
  const { data, error } = await db
    .from("project_deadlines")
    .select(COLUMNS)
    .eq("id", args.deadlineId)
    .maybeSingle();
  if (error) return { ok: false, failure: internalFailure(error) };
  if (!data) return { ok: false, failure: failure("not_found", NOT_FOUND) };
  const row = data as DeadlineRow;
  const access = await checkProjectWriteAccess(db, row.project_id, args.userId, args.userEmail);
  if (!access.ok)
    return {
      ok: false,
      failure:
        access.kind === "forbidden"
          ? failure("forbidden", DOCUMENT_EDIT_FORBIDDEN)
          : failure("not_found", NOT_FOUND),
    };
  return { ok: true, row };
}

export async function updateDeadline(
  db: Db,
  args: { userId: string; userEmail?: string | null; deadlineId: string; body: unknown },
): Promise<ServiceResult<DeadlineView>> {
  const body = asRecord(args.body);
  try {
    const located = await locateForWrite(db, args);
    if (!located.ok) return located.failure;
    const { row } = located;
    const patch: Record<string, unknown> = {};

    if (body.title !== undefined || body.due_on !== undefined || body.due_time !== undefined) {
      if (row.kind === "hearing") return failure("conflict", HEARING_DETAIL);
    }
    if (body.title !== undefined) {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (!title || title.length > MAX_TITLE_LENGTH) return failure("validation", TITLE_DETAIL);
      patch.title = title;
    }
    if (body.due_on !== undefined) {
      if (!isCalendarDate(body.due_on)) return failure("validation", DATE_DETAIL);
      patch.due_on = body.due_on;
    }
    if (body.due_time !== undefined) {
      const dueTime = body.due_time === "" ? null : body.due_time;
      if (dueTime !== null && !isClockTime(dueTime)) return failure("validation", TIME_DETAIL);
      patch.due_time = dueTime;
    }
    if (body.note !== undefined) {
      const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;
      if (note && note.length > MAX_NOTE_LENGTH) return failure("validation", NOTE_DETAIL);
      patch.note = note;
    }
    if (body.folder_id !== undefined) {
      const folder = await resolveProjectFolder(db, row.project_id, body.folder_id);
      if (!folder.ok) return failure("validation", FOLDER_DETAIL);
      patch.folder_id = folder.folderId;
    }
    if (body.completed !== undefined) {
      if (typeof body.completed !== "boolean")
        return failure("validation", "completed must be true or false");
      if (body.completed !== !!row.completed_at) {
        patch.completed_at = body.completed ? new Date().toISOString() : null;
        patch.completed_by = body.completed ? args.userId : null;
      }
    }
    if (Object.keys(patch).length === 0) return ok(await viewOf(db, row));

    const { data, error } = await db
      .from("project_deadlines")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", row.id)
      .select(COLUMNS)
      .maybeSingle();
    if (error) return internalFailure(error);
    if (!data) return failure("not_found", NOT_FOUND);
    return ok(await viewOf(db, data as DeadlineRow));
  } catch (error) {
    return internalFailure(error);
  }
}

export async function deleteDeadline(
  db: Db,
  args: { userId: string; userEmail?: string | null; deadlineId: string },
): Promise<ServiceResult<null>> {
  try {
    const located = await locateForWrite(db, args);
    if (!located.ok) return located.failure;
    if (located.row.kind === "hearing" && !located.row.completed_at)
      return failure(
        "conflict",
        "A hearing is removed when the court cancels it or when its case is disconnected.",
      );
    const { error } = await db.from("project_deadlines").delete().eq("id", located.row.id);
    if (error) return internalFailure(error);
    return ok(null);
  } catch (error) {
    return internalFailure(error);
  }
}

export type HearingDeadline = {
  /** The infoSoud event the hearing was read from ('NAR_JED:12'). */
  sourceKey: string;
  title: string;
  dueOn: string;
  dueTime: string | null;
  /** Written when the hearing is first stored; a person may change it afterwards. */
  note: string | null;
};

/**
 * Make a court case's hearings in the deadlines match what infoSoud reports:
 * a hearing ahead is added or moved to its new date, one that the court has
 * cancelled or that is no longer reported is removed. Past and completed
 * hearings are left as they are. Throws on a database error (the caller is a
 * job, which retries).
 */
export async function syncHearingDeadlines(
  db: Db,
  args: {
    courtCaseId: string;
    projectId: string;
    folderId: string | null;
    hearings: HearingDeadline[];
    /** 'YYYY-MM-DD' in the courts' time zone. */
    today: string;
  },
): Promise<{ added: number; moved: number; removed: number }> {
  const { data, error } = await db
    .from("project_deadlines")
    .select(COLUMNS)
    .eq("court_case_id", args.courtCaseId)
    .not("source_key", "is", null);
  if (error) throw error;
  const existing = new Map(((data ?? []) as DeadlineRow[]).map((row) => [row.source_key as string, row]));
  const wanted = new Map(args.hearings.map((hearing) => [hearing.sourceKey, hearing]));
  let added = 0;
  let moved = 0;
  let removed = 0;

  for (const hearing of wanted.values()) {
    if (!isCalendarDate(hearing.dueOn)) continue;
    const row = existing.get(hearing.sourceKey);
    const title = hearing.title.slice(0, MAX_TITLE_LENGTH);
    if (!row) {
      const inserted = await db.from("project_deadlines").insert({
        project_id: args.projectId,
        folder_id: args.folderId,
        kind: "hearing",
        title,
        due_on: hearing.dueOn,
        due_time: hearing.dueTime,
        note: hearing.note?.slice(0, MAX_NOTE_LENGTH) ?? null,
        court_case_id: args.courtCaseId,
        source_key: hearing.sourceKey,
      });
      // 23505: another run of the same job stored it first.
      if (inserted.error && (inserted.error as { code?: string }).code !== "23505") throw inserted.error;
      if (!inserted.error) added++;
      continue;
    }
    if (row.completed_at) continue;
    if (row.due_on === hearing.dueOn && row.due_time === hearing.dueTime && row.title === title) continue;
    const updated = await db
      .from("project_deadlines")
      .update({ due_on: hearing.dueOn, due_time: hearing.dueTime, title, updated_at: new Date().toISOString() })
      .eq("id", row.id);
    if (updated.error) throw updated.error;
    moved++;
  }

  for (const row of existing.values()) {
    if (wanted.has(row.source_key as string)) continue;
    if (row.completed_at || row.due_on < args.today) continue;
    const deleted = await db.from("project_deadlines").delete().eq("id", row.id);
    if (deleted.error) throw deleted.error;
    removed++;
  }
  return { added, moved, removed };
}
