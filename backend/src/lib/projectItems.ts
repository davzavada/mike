// What the things a project holds besides documents (its deadlines, its court
// cases) need to know about the projects around them: which ones the caller
// can open, what they are called, what the caller may do in each, and whether
// a folder belongs to a project.

import { checkProjectAccess, listAccessibleProjectIds } from "./access";
import { selectInBatches } from "./batchedQuery";
import { mapWithConcurrency } from "./concurrency";
import { can, type ProjectRole } from "./permissions";
import type { Db } from "./supabase";
import { isUuid } from "./uuid";
import { workspaceMatches, type WorkspaceFilter } from "./workspace";

export type ProjectItemScope =
  | { ok: true; names: Map<string, string> }
  /** The one project asked for does not exist for this caller. */
  | { ok: false };

type ProjectNameRow = {
  id: string;
  name: string;
  org_id: string | null;
  archived_at: string | null;
};

/**
 * The projects a list of items is read from: the one named, or every project
 * the caller can open in the workspace. Archived projects are left out.
 * Throws when a read fails, so that a failure is never an empty list.
 */
export async function loadProjectItemScope(
  db: Db,
  args: {
    userId: string;
    userEmail?: string | null;
    projectId?: string;
    workspace?: WorkspaceFilter;
  },
): Promise<ProjectItemScope> {
  let ids: string[];
  if (args.projectId !== undefined) {
    if (!isUuid(args.projectId)) return { ok: false };
    const access = await checkProjectAccess(args.projectId, args.userId, args.userEmail, db);
    if (!access.ok) return { ok: false };
    ids = [args.projectId];
  } else {
    ids = await listAccessibleProjectIds(args.userId, args.userEmail, db);
  }
  const rows = await selectInBatches<ProjectNameRow>("project names read", ids, (batch) =>
    db.from("projects").select("id, name, org_id, archived_at").in("id", batch),
  );
  const names = new Map<string, string>();
  for (const row of rows) {
    if (row.archived_at) continue;
    if (args.projectId === undefined && !workspaceMatches(args.workspace, row.org_id)) continue;
    names.set(row.id, row.name);
  }
  return { ok: true, names };
}

/** Whether the caller may change content in each of the given projects. */
export async function loadProjectEditRights(
  db: Db,
  userId: string,
  userEmail: string | null | undefined,
  projectIds: Iterable<string>,
): Promise<Map<string, boolean>> {
  const ids = [...new Set(projectIds)];
  const verdicts = await mapWithConcurrency(ids, 4, async (projectId) => {
    const access = await checkProjectAccess(projectId, userId, userEmail, db);
    return access.ok && can(access.projectRole, "content.edit");
  });
  return new Map(ids.map((id, index) => [id, verdicts[index]]));
}

/** The names of the given project folders. */
export async function loadFolderNames(
  db: Db,
  folderIds: Iterable<string | null | undefined>,
): Promise<Map<string, string>> {
  const rows = await selectInBatches<{ id: string; name: string }>("folder names read", folderIds, (batch) =>
    db.from("project_subfolders").select("id, name").in("id", batch),
  );
  return new Map(rows.map((row) => [row.id, row.name]));
}

export type ProjectWriteAccess =
  | { ok: true; role: ProjectRole }
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "forbidden" };

/** Whether the caller may change content in the project: not found, read-only, or yes. */
export async function checkProjectWriteAccess(
  db: Db,
  projectId: string,
  userId: string,
  userEmail: string | null | undefined,
): Promise<ProjectWriteAccess> {
  if (!isUuid(projectId)) return { ok: false, kind: "not_found" };
  const access = await checkProjectAccess(projectId, userId, userEmail, db);
  if (!access.ok) return { ok: false, kind: "not_found" };
  if (!can(access.projectRole, "content.edit")) return { ok: false, kind: "forbidden" };
  return { ok: true, role: access.projectRole };
}

/**
 * The folder an item is filed under, as the request names it: `null` and
 * `undefined` mean the project itself. `ok: false` when the value is not a
 * folder of that project.
 */
export async function resolveProjectFolder(
  db: Db,
  projectId: string,
  folderId: unknown,
): Promise<{ ok: true; folderId: string | null } | { ok: false }> {
  if (folderId === null || folderId === undefined || folderId === "") return { ok: true, folderId: null };
  if (typeof folderId !== "string" || !isUuid(folderId)) return { ok: false };
  const { data, error } = await db
    .from("project_subfolders")
    .select("id")
    .eq("id", folderId)
    .eq("project_id", projectId)
    .maybeSingle();
  if (error) throw error;
  return data ? { ok: true, folderId } : { ok: false };
}
