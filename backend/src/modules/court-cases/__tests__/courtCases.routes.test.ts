import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tableDb } from "../../../__tests__/helpers/tableDb";
import { resetInfosoudPacing } from "../courtCases.infosoud";
import { recorded, replay } from "./infosoudTestKit";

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
vi.mock("../../../lib/dbq/driver", () => ({ redisEnabled: () => false }));

import { courtCasesRouter } from "../courtCases.routes";

const app = express().use(express.json()).use("/court-cases", courtCasesRouter);

beforeEach(() => {
  resetInfosoudPacing(0);
  mocks.db = tableDb(
    {
      projects: [{ id: PROJECT, user_id: USER, org_id: null, visibility: "private", archived_at: null, name: "Novák v. Stavby Morava" }],
      project_subfolders: [],
      project_court_cases: [],
      project_court_case_reads: [],
      project_deadlines: [],
      db_jobs: [],
      org_members: [],
      project_access_grants: [],
    },
    { cascade: { project_court_cases: [["project_court_cases", "parent_case_id"]] } },
  ).db;
});
afterEach(() => vi.unstubAllGlobals());

describe("the court-cases routes", () => {
  it("offer the courts", async () => {
    const response = await request(app).get("/court-cases/courts");
    expect(response.status).toBe(200);
    expect(response.body.courts[0]).toEqual({ code: "NS", name: "Nejvyšší soud" });
    expect(response.body.courts.length).toBeGreaterThan(90);
  });

  it("connect a case through infoSoud, list it, mark it seen, read it again and disconnect it", async () => {
    const { fetcher } = replay(recorded("breclav-16C220-2020"));
    vi.stubGlobal("fetch", fetcher);

    const created = await request(app).post("/court-cases").send({ project_id: PROJECT, case_number: "16 C 220/2020", court: "OSJIMBV" });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ case_number: "16 C 220/2020", court_name: "Okresní soud Břeclav", new_count: 0 });
    const id = created.body.id as string;

    const listed = await request(app).get("/court-cases").query({ project_id: PROJECT });
    expect(listed.status).toBe(200);
    expect(listed.body.court_cases.map((row: { case_number: string }) => row.case_number)).toEqual(["16 C 220/2020", "28 Co 207/2021"]);

    expect((await request(app).post(`/court-cases/${id}/seen`)).status).toBe(200);
    expect((await request(app).post(`/court-cases/${id}/refresh`)).status).toBe(200);
    expect((await request(app).post("/court-cases").send({ project_id: PROJECT, case_number: "16 C 220/2020", court: "OSJIMBV" })).status).toBe(409);
    expect((await request(app).delete(`/court-cases/${id}`)).status).toBe(204);
    expect((await request(app).get("/court-cases")).body.court_cases).toEqual([]);
  });

  it("answer what infoSoud says about a case it cannot give", async () => {
    vi.stubGlobal("fetch", replay(recorded("neexistuje-16C330-2026")).fetcher);
    const missing = await request(app).post("/court-cases").send({ project_id: PROJECT, case_number: "16 C 330/2026", court: "OSJIMBV" });
    expect(missing.status).toBe(404);
    expect(missing.body.detail).toMatch(/^infoSoud has no such case/);

    vi.stubGlobal("fetch", async () => new Response("", { status: 502 }));
    const down = await request(app).post("/court-cases").send({ project_id: PROJECT, case_number: "16 C 220/2020", court: "OSJIMBV" });
    expect(down.status).toBe(503);

    const bad = await request(app).post("/court-cases").send({ project_id: PROJECT, case_number: "nonsense", court: "OSJIMBV" });
    expect(bad.status).toBe(400);
    expect((await request(app).post("/court-cases").send({ project_id: PROJECT, case_number: "16 C 220/2020" })).status).toBe(400);
    expect((await request(app).get("/court-cases").query({ workspace: "nope" })).status).toBe(400);
    expect((await request(app).post("/court-cases/nope/seen")).status).toBe(404);
    expect((await request(app).post("/court-cases/nope/refresh")).status).toBe(404);
    expect((await request(app).delete("/court-cases/nope")).status).toBe(404);
  });
});
