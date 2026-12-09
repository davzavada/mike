// infoSoud — the Ministry of Justice's record of the course of court
// proceedings (infosoud.gov.cz): for ONE spisová značka at ONE court the state
// of the case and its dated events — zahájení, jednání, rozhodnutí, opravné
// prostředky, the značka under which a higher court deals with them, právní
// moc. Okresní, krajské and vrchní soudy and the Nejvyšší soud; no Nejvyšší
// správní soud, no Ústavní soud, no insolvency. No decision texts, no parties.
//
// The site is an Angular application over a public JSON API, which this
// client speaks to. Nothing can be listed or searched: a lookup needs the
// značka and the court. The API is not documented and publishes no limit, so
// requests go out one at a time, a quarter of a second apart.
//
// Taken from the Dawmain legal research server (MIT), whose parser follows
// pravnikovo-info/infosoud (MIT, © its authors), a Python client of the same
// API. Every rule kept here was checked against the live API on 2026-12-01.

import {
  ATTRIBUTE_LABELS,
  ATTRIBUTE_LABELS_KS,
  ATTRIBUTE_LABELS_NS,
  EVENT_LABELS,
  EVENT_LABELS_NS,
  INFOSOUD_COURTS,
  INFOSOUD_REGISTERS,
  type InfosoudCourt,
} from "./courtCases.infosoudData";

const API = "https://infosoud.gov.cz/api/v1";
const SITE = "https://infosoud.gov.cz";
const REQUEST_TIMEOUT_MS = 10_000;
/** Least time between the starts of two requests. */
const REQUEST_GAP_MS = 250;
let requestGapMs = REQUEST_GAP_MS;

/** Event details read with one lookup. One request each. */
export const DETAILS_LIMIT = 14;

export type InfosoudErrorKind =
  /** The značka or the court cannot be looked up as given. */
  | "input"
  /** The court keeps no such case. */
  | "not_found"
  /** infoSoud did not answer, or answered with a failure. */
  | "unavailable"
  /** infoSoud answered something this client does not understand. */
  | "drift";

export class InfosoudError extends Error {
  readonly kind: InfosoudErrorKind;

  constructor(kind: InfosoudErrorKind, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "InfosoudError";
    this.kind = kind;
  }
}

/* ───────────────────────────── spisová značka ───────────────────────────── */

export interface InfosoudCaseNumber {
  /** 0 where the značka has none (EPR) or it was not given (the Nejvyšší soud ignores it). */
  senate: number;
  /** The register as the API spells it: upper case, no diacritics, 'P A NC'. */
  register: string;
  number: number;
  year: number;
}

/** Registers only the Nejvyšší soud keeps: such a značka needs no court. */
const NS_REGISTERS: ReadonlySet<string> = new Set(["CDO", "ODO", "TDO", "TZ", "NCU", "NSCR", "ICDO"]);

/** The usual Czech spelling of the registers that are not written in capitals. */
const REGISTER_DISPLAY: Readonly<Record<string, string>> = {
  AD: "Ad", AF: "Af", AZ: "Az", CA: "Ca", CAD: "Cad", CDO: "Cdo", CM: "Cm", CMO: "Cmo", CO: "Co",
  ECM: "ECm", ERO: "ERo", EVCM: "EVCm", ICDO: "ICdo", ICM: "ICm", KO: "Ko", KV: "Kv", NA: "Na",
  NC: "Nc", NCD: "Ncd", NCO: "Nco", NCP: "Ncp", NCU: "Ncu", NSCR: "NSČR", NT: "Nt", NTD: "Ntd",
  ODO: "Odo", "P A NC": "P a Nc", RO: "Ro", SM: "Sm", TDO: "Tdo", TO: "To", TZ: "Tz",
};

function plain(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/**
 * A spisová značka as lawyers write it — '21 Cdo 1000/2023', '1T64/2024',
 * 'sp. zn. 16 C 220/2020', 'č. j. 74 Cm 72/2020-166' (the číslo listu is
 * dropped), '3 P a Nc 53/2026', 'EPR 172039/2020', a two-digit year — as the
 * four fields the API takes. Throws an `input` error for anything else and
 * for a register infoSoud does not keep. Pure.
 */
export function parseCaseNumber(text: string, today: Date = new Date()): InfosoudCaseNumber {
  const cleaned = plain(text)
    .replace(/[   ]/g, " ")
    .replace(/^\s*(?:sp\.?\s*zn\.?|c\.?\s*j\.?|cj\.?)\s*:?\s*/i, "")
    .trim();
  const match = /^(\d{1,4})?\s*([a-z]{1,5}(?:[ .]+[a-z]{1,3}){0,2})\.?\s*(\d{1,7})\s*\/\s*(\d{4}|\d{2})(?:\s*[-–]\s*\d+)?\.?$/i.exec(cleaned);
  if (!match) throw new InfosoudError("input", "not a spisová značka");
  const register = match[2].toUpperCase().replace(/[ .]+/g, " ").trim();
  if (!INFOSOUD_REGISTERS.includes(register)) throw new InfosoudError("input", "register not kept by infoSoud");
  let year = Number(match[4]);
  if (match[4].length === 2) year += year <= today.getUTCFullYear() % 100 ? 2000 : 1900;
  const number = Number(match[3]);
  if (number < 1) throw new InfosoudError("input", "not a spisová značka");
  return { senate: match[1] ? Number(match[1]) : 0, register, number, year };
}

export function displayRegister(register: string): string {
  return REGISTER_DISPLAY[register] ?? register;
}

/** '28 Co 207/2021'; a značka without a senate ('EPR 172039/2020') drops the zero. */
export function formatCaseNumber(cn: InfosoudCaseNumber): string {
  return `${cn.senate ? `${cn.senate} ` : ""}${displayRegister(cn.register)} ${cn.number}/${cn.year}`;
}

/* ───────────────────────────────── courts ───────────────────────────────── */

export type InfosoudCourtRef = { kind: "ns" } | { kind: "court"; court: InfosoudCourt };

export const NS_CODE = "NS";
export const NS_NAME = "Nejvyšší soud";

/**
 * Codes the API recognises for a court's pobočka. Its cases are filed under
 * the main court: '69 Co 147/2022' of KS Ostrava, pobočka Olomouc, is found
 * under KSSEMOS and answers "neexistuje" under KSSEMOC (verified).
 */
const BRANCH_CODES: Readonly<Record<string, string>> = {
  KSSEMOC: "KSSEMOS",
  KSVYCPA: "KSVYCHK",
  KSSCELB: "KSSCEUL",
  OSSEMHA: "OSSEMKA",
  OSSEMKR: "OSSEMBR",
  OSSEMVM: "OSSEMVS",
};

function courtByCode(code: string): InfosoudCourt | undefined {
  const wanted = BRANCH_CODES[code] ?? code;
  return INFOSOUD_COURTS.find((court) => court.code === wanted);
}

function fold(text: string): string {
  return plain(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * The court a caller named — its infoSoud code ('OSSCEDC', 'NS') or its name
 * as infoSoud or a decision writes it ('Okresní soud Děčín', 'Okresní soud v
 * Děčíně') — as the court infoSoud files the case under. No court: the
 * Nejvyšší soud when the register is one only it keeps. Throws an `input`
 * error otherwise. Pure.
 */
export function resolveCourt(input: string | undefined | null, register: string): InfosoudCourtRef {
  const raw = input?.trim() ?? "";
  if (!raw) {
    if (NS_REGISTERS.has(register)) return { kind: "ns" };
    throw new InfosoudError("input", "no court given");
  }
  const folded = fold(raw);
  if (/^(ns|ns cr|nsjimbm|nejvyssi soud( cr| ceske republiky)?)$/.test(folded)) return { kind: "ns" };
  const byCode = courtByCode(raw.toUpperCase().replace(/\s+/g, ""));
  if (byCode) return { kind: "court", court: byCode };
  // A pobočka is filed under its main court.
  const wanted = folded.replace(/\s*poboc\w*.*$/, "");
  const byName = INFOSOUD_COURTS.find((court) => [court.name, ...court.locative].some((name) => fold(name) === wanted));
  if (byName) return { kind: "court", court: byName };
  throw new InfosoudError("input", "court not in infoSoud");
}

export function courtRefName(ref: InfosoudCourtRef): string {
  return ref.kind === "ns" ? NS_NAME : ref.court.name;
}

/** The court as resolveCourt takes it back: the code, or 'NS'. */
export function courtRefCode(ref: InfosoudCourtRef): string {
  return ref.kind === "ns" ? NS_CODE : ref.court.code;
}

function courtNameOfCode(code: string): string {
  if (code.startsWith("NS")) return NS_NAME;
  return courtByCode(code)?.name ?? code;
}

/** The courts a case can be connected at, the Nejvyšší soud first. */
export function listInfosoudCourts(): Array<{ code: string; name: string }> {
  return [
    { code: NS_CODE, name: NS_NAME },
    ...INFOSOUD_COURTS.map((court) => ({ code: court.code, name: court.locative[0] ?? court.name })),
  ];
}

/* ─────────────────────────────── the request ────────────────────────────── */

/** The body every endpoint takes: the four fields of the značka as strings and ONE court selector. Pure. */
export function requestBody(cn: InfosoudCaseNumber, ref: InfosoudCourtRef): Record<string, string> {
  const body: Record<string, string> = {
    cisloSenatu: String(cn.senate),
    druhVeci: cn.register,
    bcVec: String(cn.number),
    rocnik: String(cn.year),
  };
  if (ref.kind === "ns") body.typOrganizace = "NEJVYSSI";
  else if (ref.court.code.startsWith("OS")) body.okresniSoud = ref.court.code;
  else body.druhOrganizace = ref.court.code;
  return body;
}

/** The page of the case on infosoud.gov.cz — what a person opens to check the answer. Pure. */
export function caseUrl(cn: InfosoudCaseNumber, ref: InfosoudCourtRef): string {
  return `${SITE}/InfoSoud/detail-rizeni?${new URLSearchParams(requestBody(cn, ref)).toString()}`;
}

export type InfosoudFetch = (url: string, init: RequestInit) => Promise<Response>;

type ApiAnswer = { ok: true; data: Record<string, unknown> } | { ok: false; code: string };

// One request at a time, paced: a courtesy to an undocumented API.
let lastStart = 0;
let queue: Promise<unknown> = Promise.resolve();

function paced<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastStart + requestGapMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastStart = Date.now();
    return task();
  });
  queue = run.catch(() => undefined);
  return run;
}

/**
 * One POST. The API answers a lookup that finds nothing, and every input it
 * does not accept, with HTTP 400 and a code in `message`
 * ('RIZENI_0000#16 C 330 / 2026#Okresní soud Břeclav') — an answer, not an
 * outage, so it is returned.
 */
async function post(fetcher: InfosoudFetch, path: string, body: Record<string, string>): Promise<ApiAnswer> {
  let response: Response;
  try {
    response = await paced(() =>
      fetcher(`${API}${path}`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
  } catch (cause) {
    throw new InfosoudError("unavailable", "infoSoud did not answer", { cause });
  }
  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }
  const record = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
  if (response.status === 400 && typeof record?.message === "string") {
    return { ok: false, code: record.message.split("#")[0] };
  }
  if (!response.ok) throw new InfosoudError("unavailable", `infoSoud answered HTTP ${response.status}`);
  if (!record) throw new InfosoudError("drift", "infoSoud answered something that is not a JSON object");
  return { ok: true, data: record };
}

/* ──────────────────────────────── the model ─────────────────────────────── */

export interface InfosoudAttribute {
  code: string;
  label: string;
  value: string;
}

export interface InfosoudEvent {
  code: string;
  /** The label the infoSoud page shows for the event. */
  label: string;
  /** `poradi` — the event's number within the case (not its position in time). */
  order: number;
  /** ISO date. For a hearing (NAR_JED) the day it takes place. */
  date: string;
  cancelled: boolean;
  /** The značka under which ANOTHER court deals with this step (odvolání, dovolání). */
  other?: { caseNumber: string; court: string; courtCode: string };
  /** Present when the event's detail was read; empty when the court filled nothing in. */
  attributes?: InfosoudAttribute[];
}

export interface InfosoudCase {
  caseNumber: string;
  court: string;
  courtCode: string;
  /** Undefined at the Nejvyšší soud, which reports none. */
  state?: string;
  /** ISO date. */
  stateSince?: string;
  events: InfosoudEvent[];
  /** ISO timestamp of the court's last export — how fresh the answer is. */
  validAt?: string;
  url: string;
}

function text(value: unknown): string | undefined {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() && value.trim() !== "-" ? value.trim() : undefined;
}

/** 'CODE:order' — what stays the same about an event from one read to the next. */
export function eventKey(event: { code: string; order: number }): string {
  return `${event.code}:${event.order}`;
}

/** The answer of /rizeni/vyhledej as events, each with the other court's značka where it names one. Pure. */
export function parseEvents(data: Record<string, unknown>, cn: InfosoudCaseNumber): InfosoudEvent[] {
  const list = data.udalosti;
  if (!Array.isArray(list)) throw new InfosoudError("drift", "infoSoud's answer has no list of events");
  const ns = data.typOrganizace === "ns";
  const events: InfosoudEvent[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const code = text(raw.udalost);
    const date = text(raw.datum);
    if (!code || !date || !/^\d{4}-\d{2}-\d{2}/.test(date)) continue;
    const event: InfosoudEvent = {
      code,
      label: (ns ? EVENT_LABELS_NS[code] : undefined) ?? EVENT_LABELS[code] ?? code,
      order: typeof raw.poradi === "number" ? raw.poradi : Number(raw.poradi) || 0,
      date: date.slice(0, 10),
      cancelled: raw.zruseno === true,
    };
    const mark = raw.znackaId !== null && typeof raw.znackaId === "object" ? (raw.znackaId as Record<string, unknown>) : undefined;
    const register = text(mark?.druhVeci)?.toUpperCase();
    if (mark && register && (Number(mark.bcVec) !== cn.number || Number(mark.rocnik) !== cn.year || register !== cn.register)) {
      const courtCode = text(mark.organizace) ?? "";
      event.other = {
        caseNumber: formatCaseNumber({ senate: Number(mark.cisloSenatu) || 0, register, number: Number(mark.bcVec), year: Number(mark.rocnik) }),
        court: courtNameOfCode(courtCode),
        courtCode: courtCode.startsWith("NS") ? NS_CODE : courtCode,
      };
    }
    events.push(event);
  }
  return events;
}

/** The answer of /udalost/vyhledej as labelled attributes; '-' and empty values are dropped. Pure. */
export function parseAttributes(data: Record<string, unknown>): InfosoudAttribute[] {
  const list = Array.isArray(data.atributy) ? data.atributy : [];
  const type = data.typOrganizace;
  const out: InfosoudAttribute[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const code = text((item as Record<string, unknown>).typ);
    const value = text((item as Record<string, unknown>).hodnota);
    if (!code || !value) continue;
    const label =
      (type === "ns" ? ATTRIBUTE_LABELS_NS[code] : type === "ks" ? ATTRIBUTE_LABELS_KS[code] : undefined) ?? ATTRIBUTE_LABELS[code] ?? code;
    out.push({ code, label, value: code === "SLOZENI_SENATU" ? value.split("|").map((name) => name.trim()).join(", ") : value });
  }
  return out;
}

/**
 * Which events' details to read, most telling first, at most DETAILS_LIMIT:
 * the start (předmět řízení), every rozhodnutí and every podaný opravný
 * prostředek from the newest back (their details carry the result, the date
 * of právní moc and how the appeal ended), and the hearings still ahead (the
 * hour and the room). An EPR case has no details at all. Pure.
 */
export function detailPlan(events: InfosoudEvent[], cn: InfosoudCaseNumber, today: Date = new Date()): InfosoudEvent[] {
  if (cn.register === "EPR") return [];
  const day = today.toISOString().slice(0, 10);
  const newestFirst = [...events].reverse();
  const picked = [
    ...events.filter((event) => event.code === "NAR_JED" && !event.cancelled && event.date >= day).slice(0, 4),
    ...events.filter((event) => event.code === "ZAHAJ_RIZ").slice(0, 1),
    ...newestFirst.filter((event) => event.code === "VYD_ROZH").slice(0, 4),
    ...newestFirst.filter((event) => event.code === "POD_OP_PR").slice(0, 4),
    ...newestFirst.filter((event) => event.code === "ST_VEC_VYR").slice(0, 1),
  ];
  return [...new Set(picked)].slice(0, DETAILS_LIMIT);
}

/** '14.09.2022' → '2022-09-14'; anything else is not a date. */
export function isoOfCzechDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = /^(\d{2})\.(\d{2})\.(\d{4})/.exec(value.trim());
  return match ? `${match[3]}-${match[2]}-${match[1]}` : undefined;
}

/** The hour of '10.04.2026 09:00' as '09:00'. */
export function timeOfCzechDate(value: string | undefined): string | undefined {
  const match = /^\d{2}\.\d{2}\.\d{4}\s+(\d{1,2}):(\d{2})/.exec(value?.trim() ?? "");
  return match ? `${match[1].padStart(2, "0")}:${match[2]}` : undefined;
}

/**
 * The course of one case as infoSoud has it now: one request for the table
 * of events, and one for the detail of each event `details` picks. A detail
 * the API fails to return leaves its event without attributes; the lookup
 * itself throws InfosoudError.
 */
export async function readInfosoudCase(
  cn: InfosoudCaseNumber,
  ref: InfosoudCourtRef,
  options: {
    details?: (events: InfosoudEvent[]) => InfosoudEvent[];
    fetcher?: InfosoudFetch;
  } = {},
): Promise<InfosoudCase> {
  const fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  const body = requestBody(cn, ref);
  const answer = await post(fetcher, "/rizeni/vyhledej", body);
  if (!answer.ok) {
    if (answer.code === "RIZENI_0000") throw new InfosoudError("not_found", "infoSoud has no such case at that court");
    if (answer.code.startsWith("RIZENI_VALIDATION")) throw new InfosoudError("input", "infoSoud refused the lookup");
    throw new InfosoudError("unavailable", "infoSoud failed to load the case");
  }
  const data = answer.data;
  const events = parseEvents(data, cn);
  for (const event of options.details?.(events) ?? []) {
    try {
      const detail = await post(fetcher, "/udalost/vyhledej", { ...body, druhUdalosti: event.code, poradiUdalosti: String(event.order) });
      if (detail.ok) event.attributes = parseAttributes(detail.data);
    } catch {
      // One detail lost is a thinner answer, not a failed lookup.
    }
  }
  const validAt = text(data.platneK);
  return {
    caseNumber: formatCaseNumber(cn),
    court: text(data.organizace) ?? courtRefName(ref),
    courtCode: courtRefCode(ref),
    state: text(data.stav),
    stateSince: isoOfCzechDate(text(data.stavDatum)),
    events,
    validAt: validAt && !Number.isNaN(Date.parse(validAt)) ? new Date(validAt).toISOString() : undefined,
    url: caseUrl(cn, ref),
  };
}

/** For tests: forget when the last request went out, and set the gap between requests. */
export function resetInfosoudPacing(gapMs: number = REQUEST_GAP_MS): void {
  lastStart = 0;
  queue = Promise.resolve();
  requestGapMs = gapMs;
}
