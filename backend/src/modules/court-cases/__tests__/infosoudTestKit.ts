import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { InfosoudFetch } from "../courtCases.infosoud";

type Recorded = {
  requests: Array<{
    path: string;
    body: Record<string, string>;
    status: number;
    response: Record<string, unknown>;
  }>;
};

/** A lookup recorded from the live API on 2026-12-01 (public court records, no parties). */
export function recorded(name: string): Recorded {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url)), "utf8"),
  ) as Recorded;
}

const sameBody = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);

/**
 * An infoSoud that answers from recordings. `events` rewrites the table of
 * events of the case (to add tomorrow's news); every request is kept in
 * `calls`. A request nothing was recorded for is answered like an outage.
 */
export function replay(
  recording: Recorded,
  options: { events?: (events: Array<Record<string, unknown>>) => Array<Record<string, unknown>> } = {},
) {
  const calls: Array<{ path: string; body: Record<string, string> }> = [];
  const fetcher: InfosoudFetch = async (url, init) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    calls.push({ path, body });
    const hit = recording.requests.find((request) => request.path === path && sameBody(request.body, body));
    if (!hit) return new Response("{}", { status: 500 });
    const response =
      path === "/rizeni/vyhledej" && options.events && Array.isArray(hit.response.udalosti)
        ? { ...hit.response, udalosti: options.events(hit.response.udalosti as Array<Record<string, unknown>>) }
        : hit.response;
    return new Response(JSON.stringify(response), {
      status: hit.status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetcher, calls };
}

/** One more row of the „Průběh řízení“, as the API lists it. */
export function listedEvent(
  code: string,
  order: number,
  date: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    udalostId: null,
    udalost: code,
    poradi: order,
    datum: date,
    zruseno: false,
    znackaId: { cisloSenatu: 16, druhVeci: "C", bcVec: 220, rocnik: 2020, organizace: "OSJIMBV" },
    jednani: [],
    ...extra,
  };
}
