import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    LIST_OF_TRUSTED_LISTS_URL,
    downloadTrustedLists,
    issuerOf,
    listedServicesFor,
    parseTrustedList,
    resetTrustedLists,
    trustedLists,
    wasActiveAt,
} from "../signing.trust";
import {
    fakeLists,
    issue,
    listOfListsXml,
    makeAuthority,
    trustedListXml,
    type ListedService,
} from "./validationTestKit";

const authority = makeAuthority("Listed CA");
const unit = makeAuthority("Listed TSA CA");
const SERVICES: ListedService[] = [
    {
        provider: "Provider a.s.",
        name: "Qualified certificates",
        type: "CA/QC",
        purposes: ["ForeSignatures", "ForeSeals"],
        certificates: [authority],
    },
    { type: "TSA/QTST", certificates: [unit] },
];

beforeEach(() => {
    resetTrustedLists();
    vi.useRealTimers();
});

describe("parseTrustedList", () => {
    it("reads the services of a national list", () => {
        const parsed = parseTrustedList(trustedListXml("CZ", SERVICES));
        expect(parsed.territory).toBe("CZ");
        expect(parsed.pointers).toEqual([]);
        expect(parsed.services).toHaveLength(2);
        expect(parsed.services[0]).toMatchObject({
            country: "CZ",
            // The English name, though the Czech one comes first.
            provider: "Provider a.s.",
            name: "Qualified certificates",
            type: "CA/QC",
            purposes: ["ForeSignatures", "ForeSeals"],
            statuses: [{ status: "granted", since: new Date("2016-07-01T00:00:00Z") }],
        });
        expect(parsed.services[0].certificates[0].fingerprint256).toBe(
            authority.x509.fingerprint256,
        );
    });

    it("orders the status history newest first", () => {
        const parsed = parseTrustedList(
            trustedListXml("CZ", [
                {
                    type: "CA/QC",
                    status: "withdrawn",
                    since: "2024-03-01T00:00:00Z",
                    history: [
                        { status: "undersupervision", since: "2010-01-01T00:00:00Z" },
                        { status: "granted", since: "2016-07-01T00:00:00Z" },
                    ],
                    certificates: [authority],
                },
            ]),
        );
        const [service] = parsed.services;
        expect(service.statuses.map((period) => period.status)).toEqual([
            "withdrawn",
            "granted",
            "undersupervision",
        ]);
        expect(wasActiveAt(service, new Date("2009-06-01T00:00:00Z"))).toBe(false);
        expect(wasActiveAt(service, new Date("2012-06-01T00:00:00Z"))).toBe(true);
        expect(wasActiveAt(service, new Date("2020-06-01T00:00:00Z"))).toBe(true);
        expect(wasActiveAt(service, new Date("2025-06-01T00:00:00Z"))).toBe(false);
    });

    it("reads the pointers of the list of lists, XML ones only", () => {
        const parsed = parseTrustedList(
            listOfListsXml([
                { territory: "CZ", location: "https://tsl.example/cz.xml" },
                { territory: "CZ", location: "https://tsl.example/cz.pdf", mime: "application/pdf" },
            ]),
        );
        expect(parsed.territory).toBe("EU");
        expect(parsed.pointers).toEqual([
            { territory: "CZ", location: "https://tsl.example/cz.xml" },
        ]);
    });

    it("skips a service without a readable certificate and rejects other XML", () => {
        const xml = trustedListXml("CZ", SERVICES).replace(
            /<X509Certificate>[^<]+<\/X509Certificate>/,
            "<X509Certificate>bm90IGEgY2VydGlmaWNhdGU=</X509Certificate>",
        );
        expect(parseTrustedList(xml).services.map((service) => service.type)).toEqual([
            "TSA/QTST",
        ]);
        expect(() => parseTrustedList("<html><body>Moved</body></html>")).toThrow();
    });
});

describe("downloadTrustedLists", () => {
    it("gathers every country and names the ones it could not read", async () => {
        const lists = fakeLists(
            { CZ: SERVICES, DK: "down", SK: SERVICES },
            { insecure: ["SK"] },
        );
        const loaded = await downloadTrustedLists(lists.fetch);
        expect(loaded.missing).toEqual(["DK"]);
        // Published over plain HTTP: not read, and not asked for.
        expect(loaded.skipped).toEqual(["SK"]);
        expect(lists.requests).not.toContain("http://lists.example/SK.xml");
        expect(loaded.services.map((service) => [service.country, service.type])).toEqual([
            ["CZ", "CA/QC"],
            ["CZ", "TSA/QTST"],
        ]);
    });

    it("keeps only the services that issue certificates or timestamps", async () => {
        const lists = fakeLists({
            CZ: [...SERVICES, { type: "EDS/Q", certificates: [authority] }],
        });
        const loaded = await downloadTrustedLists(lists.fetch);
        expect(loaded.services.map((service) => service.type)).toEqual([
            "CA/QC",
            "TSA/QTST",
        ]);
    });
});

describe("trustedLists", () => {
    it("downloads once and answers from memory afterwards", async () => {
        const lists = fakeLists({ CZ: SERVICES });
        const first = await trustedLists(lists.fetch);
        const second = await trustedLists(lists.fetch);
        expect(second).toBe(first);
        expect(lists.requests).toEqual([
            LIST_OF_TRUSTED_LISTS_URL,
            "https://lists.example/CZ.xml",
        ]);
    });

    it("rejects when nothing is held and the list of lists is out of reach", async () => {
        await expect(trustedLists(fakeLists({}, { down: true }).fetch)).rejects.toThrow();
    });

    it("asks a missing country again after an hour, and only that one", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-10T08:00:00Z") });
        const countries: Record<string, ListedService[] | "down"> = {
            CZ: SERVICES,
            DK: "down",
        };
        const lists = fakeLists(countries);
        const first = await trustedLists(lists.fetch);
        expect(first.missing).toEqual(["DK"]);

        vi.setSystemTime(new Date("2026-12-10T08:30:00Z"));
        await trustedLists(lists.fetch);
        expect(lists.requests).toHaveLength(3);

        countries.DK = [{ type: "CA/QC", certificates: [unit] }];
        vi.setSystemTime(new Date("2026-12-10T09:05:00Z"));
        // The held lists answer at once; the retry lands behind them.
        expect(await trustedLists(lists.fetch)).toBe(first);
        await vi.waitFor(async () => {
            expect((await trustedLists(lists.fetch)).missing).toEqual([]);
        });
        expect(lists.requests.slice(3)).toEqual(["https://lists.example/DK.xml"]);
        const merged = await trustedLists(lists.fetch);
        expect(merged.services.map((service) => service.country).sort()).toEqual([
            "CZ",
            "CZ",
            "DK",
        ]);
        expect(merged.loadedAt).toEqual(first.loadedAt);
    });

    it("refreshes after a day and keeps a country that stopped answering", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-10T08:00:00Z") });
        const countries: Record<string, ListedService[] | "down"> = {
            CZ: SERVICES,
            ES: [{ type: "TSA/QTST", certificates: [unit] }],
        };
        const lists = fakeLists(countries);
        const first = await trustedLists(lists.fetch);

        countries.ES = "down";
        vi.setSystemTime(new Date("2026-12-11T08:01:00Z"));
        expect(await trustedLists(lists.fetch)).toBe(first);
        await vi.waitFor(async () => {
            expect((await trustedLists(lists.fetch)).missing).toEqual(["ES"]);
        });
        const refreshed = await trustedLists(lists.fetch);
        expect(refreshed.services.filter((service) => service.country === "ES")).toHaveLength(1);
        expect(refreshed.loadedAt.getTime()).toBeGreaterThan(first.loadedAt.getTime());
    });

    it("keeps the held lists when a refresh fails outright", async () => {
        vi.useFakeTimers({ now: new Date("2026-12-10T08:00:00Z") });
        const lists = fakeLists({ CZ: SERVICES });
        const first = await trustedLists(lists.fetch);
        vi.setSystemTime(new Date("2026-12-12T08:00:00Z"));
        const down = fakeLists({}, { down: true });
        expect(await trustedLists(down.fetch)).toBe(first);
        await vi.waitFor(() => expect(down.requests).toHaveLength(1));
        expect(await trustedLists(down.fetch)).toBe(first);
    });
});

describe("listedServicesFor", () => {
    async function loaded(services: ListedService[] = SERVICES) {
        return downloadTrustedLists(fakeLists({ CZ: services }).fetch);
    }

    it("finds the service that issued a certificate, with or without the issuer at hand", async () => {
        const lists = await loaded();
        const holder = issue(authority, "Holder");
        for (const pool of [[], [authority.x509]]) {
            const matches = listedServicesFor(lists, holder.x509, pool);
            expect(matches.map((match) => match.service.type)).toEqual(["CA/QC"]);
        }
        expect(issuerOf(holder.x509, [], lists)?.fingerprint256).toBe(
            authority.x509.fingerprint256,
        );
        expect(issuerOf(holder.x509, [], null)).toBeNull();
    });

    it("finds a service listed by the certificate itself", async () => {
        const root = makeAuthority("Unlisted Root");
        const tsu = issue(root, "Listed Unit");
        const lists = await loaded([{ type: "TSA/QTST", certificates: [tsu] }]);
        expect(
            listedServicesFor(lists, tsu.x509, [root.x509]).map((match) => match.service.type),
        ).toEqual(["TSA/QTST"]);
    });

    it("walks up through an intermediate the signature carries", async () => {
        const lists = await loaded();
        const intermediate = issue(authority, "Intermediate CA", { ca: true });
        const holder = issue(intermediate, "Holder");
        expect(listedServicesFor(lists, holder.x509, [])).toEqual([]);
        expect(
            listedServicesFor(lists, holder.x509, [intermediate.x509]).map(
                (match) => match.service.type,
            ),
        ).toEqual(["CA/QC"]);
    });

    it("finds nothing for a stranger, or for a namesake with another key", async () => {
        const lists = await loaded();
        const namesake = makeAuthority("Listed CA");
        expect(listedServicesFor(lists, issue(namesake, "Holder").x509, [namesake.x509])).toEqual(
            [],
        );
        expect(listedServicesFor(lists, namesake.x509, [])).toEqual([]);
    });
});
