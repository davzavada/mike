import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";

const mocks = vi.hoisted(() => ({ db: null as unknown }));
const USER = "11111111-1111-4111-8111-111111111111";
const PROJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

vi.mock("../../../middleware/auth", () => ({
  requireAuth: (_req: unknown, res: { locals: Record<string, unknown> }, next: () => void) => {
    res.locals.userId = "11111111-1111-4111-8111-111111111111";
    res.locals.userEmail = "jiri@example.com";
    next();
  },
}));
vi.mock("../../../lib/supabase", () => ({ createServerSupabase: () => mocks.db }));

import { deadlinesRouter } from "../deadlines.routes";

const app = express().use(express.json()).use("/deadlines", deadlinesRouter);

beforeEach(() => {
  mocks.db = tableDb({
    projects: [{ id: PROJECT, user_id: USER, org_id: null, visibility: "private", archived_at: null, name: "Novák v. Stavby Morava" }],
    project_subfolders: [],
    project_deadlines: [],
    org_members: [],
    project_access_grants: [],
  }).db;
});

describe("the deadlines routes", () => {
  it("add, list, complete and delete a deadline", async () => {
    const created = await request(app).post("/deadlines").send({ project_id: PROJECT, title: "Odvolání", due_on: "2026-12-20" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: "Odvolání", due_on: "2026-12-20", project_name: "Novák v. Stavby Morava" });
    const id = created.body.id as string;

    const listed = await request(app).get("/deadlines").query({ project_id: PROJECT, workspace: "personal" });
    expect(listed.status).toBe(200);
    expect(listed.body.deadlines.map((row: { id: string }) => row.id)).toEqual([id]);

    const done = await request(app).patch(`/deadlines/${id}`).send({ completed: true });
    expect(done.status).toBe(200);
    expect(done.body.completed_at).toEqual(expect.any(String));
    expect((await request(app).get("/deadlines")).body.deadlines).toEqual([]);
    expect((await request(app).get("/deadlines").query({ include_completed: "1" })).body.deadlines).toHaveLength(1);

    expect((await request(app).delete(`/deadlines/${id}`)).status).toBe(204);
    expect((await request(app).delete(`/deadlines/${id}`)).status).toBe(404);
  });

  it("answer a bad body, an unknown project and a bad workspace as such", async () => {
    const bad = await request(app).post("/deadlines").send({ project_id: PROJECT, title: "", due_on: "2026-12-20" });
    expect(bad.status).toBe(400);
    expect(bad.body.detail).toBe("Give the deadline a name of at most 300 characters.");
    expect((await request(app).post("/deadlines").send({ project_id: "nope", title: "x", due_on: "2026-12-20" })).status).toBe(404);
    expect((await request(app).get("/deadlines").query({ project_id: "nope" })).status).toBe(404);
    expect((await request(app).get("/deadlines").query({ workspace: "nope" })).status).toBe(400);
    expect((await request(app).patch("/deadlines/nope").send({ completed: true })).status).toBe(404);
  });
});
