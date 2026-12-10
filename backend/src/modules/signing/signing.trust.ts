// The EU trusted lists: which authorities a member state supervises, for which
// service, and since when. The list of lists published by the European
// Commission points at one list per country; each names its trust service
// providers and the certificates their services sign with.

import { X509Certificate } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import { isIssuedBy } from "./signing.verify";

export const LIST_OF_TRUSTED_LISTS_URL =
    "https://ec.europa.eu/tools/lotl/eu-lotl.xml";

const TSL_XML_MIME = "application/vnd.etsi.tsl+xml";
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
/** Countries that did not answer are asked again sooner. */
const RETRY_MISSING_AFTER_MS = 60 * 60 * 1000;
const PARALLEL_DOWNLOADS = 6;

/** Statuses under which a service is supervised or accredited. */
const ACTIVE_STATUSES = new Set([
    "granted",
    "recognisedatnationallevel",
    "undersupervision",
    "supervisionincessation",
    "accredited",
    "setbynationallaw",
]);

export type TrustService = {
    /** The member state whose list names the service, e.g. "CZ". */
    country: string;
    provider: string;
    name: string;
    /** The end of the service type URI, e.g. "CA/QC" or "TSA/QTST". */
    type: string;
    /** The status periods, newest first. */
    statuses: { status: string; since: Date }[];
    /** What its qualified certificates are for: "ForeSignatures", "ForeSeals", … */
    purposes: string[];
    certificates: X509Certificate[];
};

export type TrustedListSource = { territory: string; location: string };

export type TrustedLists = {
    /** When every list was last downloaded. */
    loadedAt: Date;
    /** When the missing countries were last asked. */
    checkedAt: Date;
    /** Where each national list is published. */
    sources: TrustedListSource[];
    services: TrustService[];
    /** Countries whose list could not be read; services held earlier are kept. */
    missing: string[];
    /** Countries whose list is only published over plain HTTP, so it is not read. */
    skipped: string[];
    bySubject: Map<string, { service: TrustService; certificate: X509Certificate }[]>;
};

type Xml = Record<string, unknown>;

const ARRAYS = new Set([
    "OtherTSLPointer",
    "OtherInformation",
    "TrustServiceProvider",
    "TSPService",
    "Name",
    "DigitalId",
    "ServiceHistoryInstance",
    "Extension",
]);

const parser = new XMLParser({
    removeNSPrefix: true,
    ignoreAttributes: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    isArray: (name) => ARRAYS.has(name),
    // Lists run to megabytes of base64; none of it is an entity.
    processEntities: false,
});

function child(node: unknown, ...path: string[]): unknown {
    let current: unknown = node;
    for (const key of path) {
        if (!current || typeof current !== "object") return undefined;
        current = (current as Xml)[key];
    }
    return current;
}

function list(node: unknown): unknown[] {
    if (node === undefined || node === null) return [];
    return Array.isArray(node) ? node : [node];
}

function text(node: unknown): string {
    if (typeof node === "string") return node.trim();
    if (node && typeof node === "object") {
        const value = (node as Xml)["#text"];
        if (typeof value === "string") return value.trim();
    }
    return "";
}

/** The English name when the list gives one, else the first. */
function nameOf(node: unknown): string {
    const names = list(child(node, "Name"));
    const english = names.find(
        (name) => name && typeof name === "object" && (name as Xml)["@_lang"] === "en",
    );
    return text(english ?? names[0]);
}

function lastSegments(uri: string, marker: string): string {
    const at = uri.indexOf(marker);
    return at < 0 ? uri : uri.slice(at + marker.length);
}

function statusPeriod(node: unknown): { status: string; since: Date } | null {
    const status = lastSegments(
        text(child(node, "ServiceStatus")),
        "/Svcstatus/",
    ).toLowerCase();
    const since = new Date(text(child(node, "StatusStartingTime")));
    if (!status || Number.isNaN(since.getTime())) return null;
    return { status, since };
}

export type ParsedTrustedList = {
    territory: string;
    services: TrustService[];
    /** Other lists this one points at, with the country each covers. */
    pointers: TrustedListSource[];
};

/** Reads one trusted list, or the list of lists. Throws on anything else. */
export function parseTrustedList(xml: string): ParsedTrustedList {
    const root = child(parser.parse(xml), "TrustServiceStatusList");
    if (!root) throw new Error("not a trusted list");
    const scheme = child(root, "SchemeInformation");
    const territory = text(child(scheme, "SchemeTerritory"));

    const pointers: ParsedTrustedList["pointers"] = [];
    for (const pointer of list(child(scheme, "PointersToOtherTSL", "OtherTSLPointer"))) {
        const location = text(child(pointer, "TSLLocation"));
        const details = list(child(pointer, "AdditionalInformation", "OtherInformation"));
        const mime = details.map((detail) => text(child(detail, "MimeType"))).find(Boolean);
        const country = details
            .map((detail) => text(child(detail, "SchemeTerritory")))
            .find(Boolean);
        if (location && country && mime === TSL_XML_MIME)
            pointers.push({ territory: country, location });
    }

    const services: TrustService[] = [];
    for (const provider of list(
        child(root, "TrustServiceProviderList", "TrustServiceProvider"),
    )) {
        const providerName = nameOf(child(provider, "TSPInformation", "TSPName"));
        for (const entry of list(child(provider, "TSPServices", "TSPService"))) {
            const info = child(entry, "ServiceInformation");
            const current = statusPeriod(info);
            if (!current) continue;
            const statuses = [current];
            for (const instance of list(
                child(entry, "ServiceHistory", "ServiceHistoryInstance"),
            )) {
                const period = statusPeriod(instance);
                if (period) statuses.push(period);
            }
            statuses.sort((a, b) => b.since.getTime() - a.since.getTime());

            const certificates: X509Certificate[] = [];
            for (const id of list(child(info, "ServiceDigitalIdentity", "DigitalId"))) {
                const encoded = text(child(id, "X509Certificate"));
                if (!encoded) continue;
                try {
                    certificates.push(
                        new X509Certificate(Buffer.from(encoded, "base64")),
                    );
                } catch {
                    // A certificate node:crypto cannot read identifies nothing here.
                }
            }
            if (certificates.length === 0) continue;

            const purposes: string[] = [];
            for (const extension of list(
                child(info, "ServiceInformationExtensions", "Extension"),
            )) {
                const uri = text(child(extension, "AdditionalServiceInformation", "URI"));
                if (uri) purposes.push(lastSegments(uri, "/SvcInfoExt/"));
            }

            services.push({
                country: territory,
                provider: providerName,
                name: nameOf(child(info, "ServiceName")),
                type: lastSegments(
                    text(child(info, "ServiceTypeIdentifier")),
                    "/Svctype/",
                ),
                statuses,
                purposes,
                certificates,
            });
        }
    }
    return { territory, services, pointers };
}

/** Whether a service was supervised or accredited at `time`. */
export function wasActiveAt(service: TrustService, time: Date): boolean {
    const period = service.statuses.find(
        (candidate) => candidate.since.getTime() <= time.getTime(),
    );
    return period ? ACTIVE_STATUSES.has(period.status) : false;
}

function index(
    services: TrustService[],
    rest: Pick<TrustedLists, "loadedAt" | "checkedAt" | "sources" | "missing" | "skipped">,
): TrustedLists {
    const bySubject: TrustedLists["bySubject"] = new Map();
    for (const service of services) {
        for (const certificate of service.certificates) {
            const sameSubject = bySubject.get(certificate.subject) ?? [];
            sameSubject.push({ service, certificate });
            bySubject.set(certificate.subject, sameSubject);
        }
    }
    return { ...rest, services, bySubject };
}

export type TrustedListFetch = (url: string) => Promise<string>;

/** The services that issue certificates or timestamps; the rest is never asked for. */
function relevant(service: TrustService): boolean {
    return (
        service.type.startsWith("CA/") ||
        service.type.startsWith("TSA") ||
        service.type === "NationalRootCA-QC"
    );
}

async function downloadCountries(
    sources: readonly TrustedListSource[],
    fetchText: TrustedListFetch,
): Promise<{ services: TrustService[]; missing: string[] }> {
    const services: TrustService[] = [];
    const missing: string[] = [];
    let next = 0;
    const worker = async () => {
        while (next < sources.length) {
            const source = sources[next];
            next += 1;
            try {
                const parsed = parseTrustedList(await fetchText(source.location));
                for (const service of parsed.services) {
                    if (relevant(service))
                        services.push({ ...service, country: source.territory });
                }
            } catch {
                missing.push(source.territory);
            }
        }
    };
    await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker));
    return { services, missing: missing.sort() };
}

/**
 * Downloads the list of lists and every national list it points at. A
 * country whose list cannot be read keeps the services `previous` held for
 * it and is named in `missing`.
 */
export async function downloadTrustedLists(
    fetchText: TrustedListFetch,
    previous: TrustedLists | null = null,
): Promise<TrustedLists> {
    const top = parseTrustedList(await fetchText(LIST_OF_TRUSTED_LISTS_URL));
    const national = top.pointers.filter((pointer) => pointer.territory !== "EU");
    // The lists are trusted because they come from the address the European
    // Commission names, over TLS. One fetched over plain HTTP could be
    // rewritten on the way, so it is left out.
    const sources = national.filter((pointer) =>
        pointer.location.startsWith("https://"),
    );
    const skipped = national
        .filter((pointer) => !sources.includes(pointer))
        .map((pointer) => pointer.territory)
        .sort();
    const { services, missing } = await downloadCountries(sources, fetchText);
    const kept = (previous?.services ?? []).filter((service) =>
        missing.includes(service.country),
    );
    const now = new Date();
    return index([...services, ...kept], {
        loadedAt: now,
        checkedAt: now,
        sources,
        missing,
        skipped,
    });
}

/** Tries again the countries `lists` is missing; the others are kept as they are. */
async function retryMissing(
    lists: TrustedLists,
    fetchText: TrustedListFetch,
): Promise<TrustedLists> {
    const { services, missing } = await downloadCountries(
        lists.sources.filter((source) => lists.missing.includes(source.territory)),
        fetchText,
    );
    const arrived = new Set(services.map((service) => service.country));
    return index(
        [
            ...lists.services.filter((service) => !arrived.has(service.country)),
            ...services,
        ],
        {
            loadedAt: lists.loadedAt,
            checkedAt: new Date(),
            sources: lists.sources,
            missing,
            skipped: lists.skipped,
        },
    );
}

let cached: TrustedLists | null = null;
let loading: Promise<TrustedLists> | null = null;

/**
 * The trusted lists, downloaded on first use and again once a day; countries
 * that did not answer are asked again every hour. A refresh runs behind the
 * lists already held and keeps them when it fails; with none held, the first
 * download is awaited and may reject.
 */
export async function trustedLists(fetchText: TrustedListFetch): Promise<TrustedLists> {
    const held = cached;
    const now = Date.now();
    const refresh =
        !held || now - held.loadedAt.getTime() >= REFRESH_AFTER_MS
            ? () => downloadTrustedLists(fetchText, held)
            : held.missing.length > 0 &&
                now - held.checkedAt.getTime() >= RETRY_MISSING_AFTER_MS
              ? () => retryMissing(held, fetchText)
              : null;
    if (refresh && !loading) {
        loading = refresh()
            .then((lists) => {
                cached = lists;
                return lists;
            })
            .finally(() => {
                loading = null;
            });
        // A failed refresh leaves the held lists in place.
        loading.catch(() => undefined);
    }
    if (held) return held;
    return loading as Promise<TrustedLists>;
}

/** Forgets the held lists, so a test starts from nothing. */
export function resetTrustedLists(): void {
    cached = null;
    loading = null;
}

export type TrustMatch = {
    service: TrustService;
    /** The certificate of the path the service's identity vouches for. */
    certificate: X509Certificate;
};

function sameKey(a: X509Certificate, b: X509Certificate): boolean {
    try {
        return a.publicKey.equals(b.publicKey);
    } catch {
        return false;
    }
}

/**
 * The certificate of the authority that issued `certificate`: one the
 * signature carries, or one a trusted list names.
 */
export function issuerOf(
    certificate: X509Certificate,
    pool: readonly X509Certificate[],
    lists: TrustedLists | null,
): X509Certificate | null {
    const carried = pool.find(
        (candidate) =>
            candidate.fingerprint256 !== certificate.fingerprint256 &&
            isIssuedBy(certificate, candidate),
    );
    if (carried) return carried;
    const listed = (lists?.bySubject.get(certificate.issuer) ?? []).find((entry) =>
        isIssuedBy(certificate, entry.certificate),
    );
    return listed?.certificate ?? null;
}

/**
 * The listed services that stand behind `certificate`: those whose identity
 * is a certificate on its path (the same name and key), or the issuer of
 * one. `pool` holds the other certificates the signature carries.
 */
export function listedServicesFor(
    lists: TrustedLists,
    certificate: X509Certificate,
    pool: readonly X509Certificate[],
): TrustMatch[] {
    const matches: TrustMatch[] = [];
    const add = (service: TrustService, vouched: X509Certificate) => {
        // The nearest certificate a service vouches for names it once.
        if (!matches.some((match) => match.service === service))
            matches.push({ service, certificate: vouched });
    };
    const seen = new Set<string>();
    let current: X509Certificate | null = certificate;
    for (let depth = 0; current && depth < 8; depth += 1) {
        const subject: X509Certificate = current;
        if (seen.has(subject.fingerprint256)) break;
        seen.add(subject.fingerprint256);
        // A list may hold an older certificate of the same key.
        for (const listed of lists.bySubject.get(subject.subject) ?? []) {
            if (sameKey(subject, listed.certificate)) add(listed.service, subject);
        }
        for (const listed of lists.bySubject.get(subject.issuer) ?? []) {
            if (
                !sameKey(subject, listed.certificate) &&
                isIssuedBy(subject, listed.certificate)
            )
                add(listed.service, subject);
        }
        current = issuerOf(subject, pool, lists);
    }
    return matches;
}
