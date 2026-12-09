import { beforeEach, describe, expect, it } from "vitest";
import {
  InfosoudError,
  caseUrl,
  detailPlan,
  formatCaseNumber,
  isoOfCzechDate,
  listInfosoudCourts,
  parseCaseNumber,
  parseEvents,
  readInfosoudCase,
  requestBody,
  resetInfosoudPacing,
  resolveCourt,
  timeOfCzechDate,
} from "../courtCases.infosoud";
import { recorded, replay } from "./infosoudTestKit";

const TODAY = new Date("2026-12-09T08:00:00Z");

beforeEach(() => resetInfosoudPacing(0));

describe("a spisová značka", () => {
  it.each([
    ["16 C 220/2020", { senate: 16, register: "C", number: 220, year: 2020 }],
    ["sp. zn. 28 Co 207/2021", { senate: 28, register: "CO", number: 207, year: 2021 }],
    ["č. j. 74 Cm 72/2020-166", { senate: 74, register: "CM", number: 72, year: 2020 }],
    ["1T64/2024", { senate: 1, register: "T", number: 64, year: 2024 }],
    ["3 P a Nc 53/2026", { senate: 3, register: "P A NC", number: 53, year: 2026 }],
    ["EPR 172039/2020", { senate: 0, register: "EPR", number: 172039, year: 2020 }],
    ["21 Cdo 1000/23", { senate: 21, register: "CDO", number: 1000, year: 2023 }],
    ["5 C 12/98", { senate: 5, register: "C", number: 12, year: 1998 }],
  ])("reads %s", (text, expected) => {
    expect(parseCaseNumber(text, TODAY)).toEqual(expected);
  });

  it.each(["", "hello", "16 C 220", "2 As 15/2024", "16 C 0/2020"])("refuses %j", (text) => {
    expect(() => parseCaseNumber(text, TODAY)).toThrowError(InfosoudError);
  });

  it("is written back as lawyers write it", () => {
    expect(formatCaseNumber({ senate: 28, register: "CO", number: 207, year: 2021 })).toBe("28 Co 207/2021");
    expect(formatCaseNumber({ senate: 0, register: "EPR", number: 172039, year: 2020 })).toBe("EPR 172039/2020");
    expect(formatCaseNumber({ senate: 3, register: "P A NC", number: 53, year: 2026 })).toBe("3 P a Nc 53/2026");
  });
});

describe("the court", () => {
  it("is found by its code, by either form of its name, and a pobočka under its main court", () => {
    const breclav = { kind: "court", court: expect.objectContaining({ code: "OSJIMBV" }) };
    expect(resolveCourt("OSJIMBV", "C")).toEqual(breclav);
    expect(resolveCourt("Okresní soud v Břeclavi", "C")).toEqual(breclav);
    expect(resolveCourt("okresni soud breclav", "C")).toEqual(breclav);
    expect(resolveCourt("KSSEMOC", "CO")).toEqual({
      kind: "court",
      court: expect.objectContaining({ code: "KSSEMOS" }),
    });
    expect(resolveCourt("Krajský soud v Ostravě, pobočka Olomouc", "CO")).toEqual({
      kind: "court",
      court: expect.objectContaining({ code: "KSSEMOS" }),
    });
  });

  it("may be left out only for a register the Nejvyšší soud alone keeps", () => {
    expect(resolveCourt("", "CDO")).toEqual({ kind: "ns" });
    expect(resolveCourt("NS", "C")).toEqual({ kind: "ns" });
    expect(() => resolveCourt("", "C")).toThrowError(InfosoudError);
    expect(() => resolveCourt("Nejvyšší správní soud", "C")).toThrowError(InfosoudError);
  });

  it("is offered in a list that starts with the Nejvyšší soud", () => {
    const courts = listInfosoudCourts();
    expect(courts[0]).toEqual({ code: "NS", name: "Nejvyšší soud" });
    expect(courts).toContainEqual({ code: "OSJIMBV", name: "Okresní soud v Břeclavi" });
    expect(new Set(courts.map((court) => court.code)).size).toBe(courts.length);
  });

  it("is named in the request by the field its kind takes", () => {
    const cn = parseCaseNumber("16 C 220/2020", TODAY);
    expect(requestBody(cn, resolveCourt("OSJIMBV", "C"))).toEqual({
      cisloSenatu: "16",
      druhVeci: "C",
      bcVec: "220",
      rocnik: "2020",
      okresniSoud: "OSJIMBV",
    });
    expect(requestBody(cn, resolveCourt("KSJIMBM", "C"))).toMatchObject({ druhOrganizace: "KSJIMBM" });
    expect(requestBody(cn, { kind: "ns" })).toMatchObject({ typOrganizace: "NEJVYSSI" });
    expect(caseUrl(cn, resolveCourt("OSJIMBV", "C"))).toBe(
      "https://infosoud.gov.cz/InfoSoud/detail-rizeni?cisloSenatu=16&druhVeci=C&bcVec=220&rocnik=2020&okresniSoud=OSJIMBV",
    );
  });
});

describe("the answer", () => {
  const cn = parseCaseNumber("16 C 220/2020", TODAY);
  const ref = resolveCourt("OSJIMBV", "C");

  it("lists the events with their labels and the higher court's značka", () => {
    const events = parseEvents(recorded("breclav-16C220-2020").requests[0].response, cn);
    expect(events).toHaveLength(13);
    expect(events[0]).toEqual({ code: "ZAHAJ_RIZ", label: "Zahájení řízení", order: 1, date: "2020-07-22", cancelled: false });
    expect(events.find((event) => event.code === "ODVOLANI")).toMatchObject({
      label: "Řízení o opravném prostředku u krajského a vrchního soudu",
      other: { caseNumber: "28 Co 207/2021", court: "Krajský soud Brno", courtCode: "KSJIMBM" },
    });
  });

  it("is not understood without a list of events", () => {
    expect(() => parseEvents({ stav: "x" }, cn)).toThrowError(InfosoudError);
  });

  it("reads the details the plan asks for, one request each", async () => {
    const { fetcher, calls } = replay(recorded("breclav-16C220-2020"));
    const result = await readInfosoudCase(cn, ref, { fetcher, details: (events) => detailPlan(events, cn, TODAY) });

    expect(result).toMatchObject({
      caseNumber: "16 C 220/2020",
      court: "Okresní soud Břeclav",
      courtCode: "OSJIMBV",
      state: "Odškrtnutá - evidenčně ukončená věc",
      stateSince: "2022-09-15",
      validAt: "2026-12-01T06:39:29.000Z",
    });
    // The start, the decision, both appeals and the way the case was dealt with.
    expect(calls.map((call) => call.body.druhUdalosti ?? "list")).toEqual([
      "list", "ZAHAJ_RIZ", "VYD_ROZH", "POD_OP_PR", "POD_OP_PR", "ST_VEC_VYR",
    ]);
    const start = result.events.find((event) => event.code === "ZAHAJ_RIZ");
    expect(start?.attributes).toContainEqual({ code: "PREDM_RIZ", label: "Předmět řízení", value: "39.740 Kč s příslušenstvím" });
    expect(result.events.find((event) => event.code === "VRAC_SPIS")?.attributes).toBeUndefined();
  });

  it("asks for a hearing ahead first, and for nothing of an EPR case", () => {
    const events = parseEvents(recorded("breclav-16C220-2020").requests[0].response, cn);
    const before = new Date("2021-09-01T08:00:00Z");
    expect(detailPlan(events, cn, before)[0]).toMatchObject({ code: "NAR_JED", order: 12 });
    expect(detailPlan(events, { ...cn, register: "EPR" }, before)).toEqual([]);
  });

  it("says a case the court does not keep is not found", async () => {
    const { fetcher } = replay(recorded("neexistuje-16C330-2026"));
    await expect(readInfosoudCase(parseCaseNumber("16 C 330/2026", TODAY), ref, { fetcher })).rejects.toMatchObject({
      name: "InfosoudError",
      kind: "not_found",
    });
  });

  it("says infoSoud is unavailable when it fails or does not answer", async () => {
    await expect(
      readInfosoudCase(cn, ref, { fetcher: async () => new Response("oops", { status: 502 }) }),
    ).rejects.toMatchObject({ kind: "unavailable" });
    await expect(
      readInfosoudCase(cn, ref, {
        fetcher: async () => {
          throw new TypeError("fetch failed");
        },
      }),
    ).rejects.toMatchObject({ kind: "unavailable" });
    await expect(
      readInfosoudCase(cn, ref, { fetcher: async () => new Response("[]", { status: 200 }) }),
    ).rejects.toMatchObject({ kind: "drift" });
  });

  it("keeps the lookup when one detail fails", async () => {
    const recording = recorded("breclav-16C220-2020");
    const { fetcher } = replay({ requests: recording.requests.slice(0, 1) });
    const result = await readInfosoudCase(cn, ref, { fetcher, details: (events) => events.slice(0, 2) });
    expect(result.events).toHaveLength(13);
    expect(result.events.every((event) => event.attributes === undefined)).toBe(true);
  });
});

describe("requests", () => {
  it("leave one after another, a quarter of a second apart", async () => {
    resetInfosoudPacing();
    const starts: number[] = [];
    const recording = recorded("breclav-16C220-2020");
    const { fetcher } = replay(recording);
    const cn = parseCaseNumber("16 C 220/2020", TODAY);
    await readInfosoudCase(cn, resolveCourt("OSJIMBV", "C"), {
      fetcher: (url, init) => (starts.push(Date.now()), fetcher(url, init)),
      details: (events) => events.slice(0, 2),
    });
    expect(starts).toHaveLength(3);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(240);
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(240);
  });
});

describe("a Czech date", () => {
  it("is read with and without its hour", () => {
    expect(isoOfCzechDate("14.09.2022")).toBe("2022-09-14");
    expect(isoOfCzechDate("27.09.2021 10:35")).toBe("2021-09-27");
    expect(isoOfCzechDate("soon")).toBeUndefined();
    expect(timeOfCzechDate("27.09.2021 9:05")).toBe("09:05");
    expect(timeOfCzechDate("27.09.2021")).toBeUndefined();
  });
});
