// RFC 3161 client: asks a time-stamp authority to timestamp a digest and
// checks that the token it returns covers exactly that digest.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
    DerParseError,
    TAG,
    children,
    decodeOid,
    derTrue,
    octetString,
    readNode,
    sequence,
    smallInteger,
    unsignedInteger,
} from "./signing.der";
import {
    digestAlgorithmIdentifier,
    digestNameForOid,
    type DigestName,
} from "./signing.cms";

const ROOTS_DIR = path.resolve(__dirname, "../../../assets/tsa-roots");
let authorityRoots: readonly string[] | null = null;

/**
 * Root certificates of authorities whose servers present a TLS certificate
 * Node does not trust out of the box. PostSignum serves RFC 3161 from hosts
 * certified under its own root; without it a request to them fails in the
 * TLS handshake.
 */
export function timestampAuthorityRoots(): readonly string[] {
    authorityRoots ??= readdirSync(ROOTS_DIR)
        .filter((name) => name.endsWith(".pem"))
        .sort()
        .map((name) => readFileSync(path.join(ROOTS_DIR, name), "utf8"));
    return authorityRoots;
}

/**
 * The authority used until a person sets their own: Sectigo's qualified
 * timestamping service, which needs no account.
 */
export const DEFAULT_TIMESTAMP_AUTHORITY_URL =
    "https://timestamp.sectigo.com/qualified";

/**
 * Authorities that publish a minimum time between two requests. Sectigo's
 * fair-use policy asks for at least 15 seconds.
 */
const MIN_REQUEST_INTERVAL_MS: Record<string, number> = {
    "timestamp.sectigo.com": 15_000,
};
/** A request that would wait longer than this is refused instead. */
const MAX_QUEUE_WAIT_MS = 60_000;
const nextRequestAt = new Map<string, number>();

/**
 * Holds a request to an authority with a published minimum interval until
 * its turn. Requests queue in order; one that would wait over a minute is
 * refused so the person is told instead of watching a spinner.
 */
async function waitForTurn(authorityUrl: string): Promise<void> {
    let host: string;
    try {
        host = new URL(authorityUrl).hostname;
    } catch {
        return;
    }
    const interval = MIN_REQUEST_INTERVAL_MS[host];
    if (!interval) return;
    const now = Date.now();
    const turn = Math.max(now, nextRequestAt.get(host) ?? 0);
    if (turn - now > MAX_QUEUE_WAIT_MS) {
        throw new TimestampError(
            "busy",
            "Too many timestamp requests are waiting for this authority.",
        );
    }
    nextRequestAt.set(host, turn + interval);
    if (turn > now) await new Promise((resolve) => setTimeout(resolve, turn - now));
}

/** Forgets earlier requests, so tests do not wait on one another. */
export function resetTimestampPacing(): void {
    nextRequestAt.clear();
}

export type TimestampAuthority = {
    url: string;
    username?: string | null;
    password?: string | null;
};

export type TimestampFailure =
    /** The authority could not be reached, or did not answer in time. */
    | "unreachable"
    /** The address is not one the server may call. */
    | "blocked"
    /** The authority refused the credentials. */
    | "unauthorized"
    /** The authority answered, but not with a granted timestamp. */
    | "rejected"
    /** The authority limits how often it may be asked, and a queue has formed. */
    | "busy"
    /** The answer is not a timestamp for the digest that was sent. */
    | "invalid_response";

export class TimestampError extends Error {
    constructor(
        readonly reason: TimestampFailure,
        message: string,
        options?: { cause?: unknown },
    ) {
        super(message, options);
        this.name = "TimestampError";
    }
}

export type TimestampToken = {
    /** The TimeStampToken (a CMS ContentInfo), DER. */
    token: Buffer;
    /** The time the authority put in the token. */
    time: Date;
};

export type TimestampFetch = (
    url: string,
    init: {
        method: "POST";
        headers: Record<string, string>;
        body: Uint8Array;
        signal: AbortSignal;
    },
) => Promise<{
    status: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}>;

const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_TST_INFO = "1.2.840.113549.1.9.16.1.4";
const MAX_RESPONSE_BYTES = 256 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;

export function timestampRequest(
    digest: DigestName,
    imprint: Uint8Array,
    nonce: Uint8Array,
): Buffer {
    return sequence(
        smallInteger(1),
        sequence(digestAlgorithmIdentifier(digest), octetString(imprint)),
        unsignedInteger(nonce),
        // certReq: the token must carry the authority's certificate, or a
        // validator has nothing to check the timestamp against.
        derTrue,
    );
}

/** GeneralizedTime "YYYYMMDDHHMMSS[.f…]Z". */
function parseGeneralizedTime(value: Uint8Array): Date | null {
    const text = Buffer.from(value).toString("latin1");
    const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:[.,](\d+))?Z$/.exec(
        text,
    );
    if (!match) return null;
    const [, year, month, day, hour, minute, second, fraction] = match;
    const millis = fraction ? Math.round(Number(`0.${fraction}`) * 1000) : 0;
    const time = Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
        millis,
    );
    return Number.isNaN(time) ? null : new Date(time);
}

function stripLeadingZeros(bytes: Uint8Array): Buffer {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
    return Buffer.from(bytes.subarray(start));
}

/** Reads the TSTInfo out of a TimeStampToken. */
export function readTimestampToken(token: Uint8Array): {
    time: Date;
    digest: DigestName | null;
    imprint: Buffer;
    nonce: Buffer | null;
} {
    const contentInfo = children(readNode(token).value);
    if (decodeOid(contentInfo[0].value) !== OID_SIGNED_DATA)
        throw new DerParseError("timestamp token is not SignedData");
    const signedData = children(readNode(contentInfo[1].value).value);
    const encapsulated = children(signedData[2].value);
    if (decodeOid(encapsulated[0].value) !== OID_TST_INFO)
        throw new DerParseError("timestamp token carries no TSTInfo");
    const tstInfo = children(
        readNode(readNode(encapsulated[1].value).value).value,
    );
    // version, policy, messageImprint, serialNumber, genTime, then optionals.
    const messageImprint = children(tstInfo[2].value);
    const algorithm = decodeOid(children(messageImprint[0].value)[0].value);
    const time = parseGeneralizedTime(tstInfo[4].value);
    if (!time) throw new DerParseError("timestamp token has no readable time");
    const nonce = tstInfo.slice(5).find((node) => node.tag === TAG.INTEGER);
    return {
        time,
        digest: digestNameForOid(algorithm),
        imprint: Buffer.from(messageImprint[1].value),
        nonce: nonce ? stripLeadingZeros(nonce.value) : null,
    };
}

function tokenFromResponse(response: Uint8Array): Buffer {
    const fields = children(readNode(response).value);
    const [status, statusText] = children(fields[0].value);
    const code = status.value.length === 1 ? status.value[0] : -1;
    // 0 granted, 1 grantedWithMods.
    if (code !== 0 && code !== 1) {
        // PostSignum answers a wrong password with HTTP 200 and a rejection
        // whose status text reads "not authenticated".
        const text =
            statusText?.tag === TAG.SEQUENCE
                ? Buffer.from(statusText.value).toString("utf8")
                : "";
        if (/authenticat|authoriz|credential|password/i.test(text)) {
            throw new TimestampError(
                "unauthorized",
                "The timestamp authority refused the user name or password.",
            );
        }
        throw new TimestampError(
            "rejected",
            `The timestamp authority refused the request (status ${code}).`,
        );
    }
    if (!fields[1]) {
        throw new TimestampError(
            "invalid_response",
            "The timestamp authority returned no timestamp.",
        );
    }
    return Buffer.from(fields[1].raw);
}

export async function requestTimestamp(
    authority: TimestampAuthority,
    data: Uint8Array,
    options: { fetch: TimestampFetch; digest?: DigestName },
): Promise<TimestampToken> {
    const digest = options.digest ?? "sha256";
    const imprint = createHash(digest).update(data).digest();
    return requestTimestampForDigest(authority, digest, imprint, options.fetch);
}

export async function requestTimestampForDigest(
    authority: TimestampAuthority,
    digest: DigestName,
    imprint: Buffer,
    fetchImpl: TimestampFetch,
): Promise<TimestampToken> {
    const nonce = stripLeadingZeros(randomBytes(8));
    const headers: Record<string, string> = {
        "Content-Type": "application/timestamp-query",
        Accept: "application/timestamp-reply",
    };
    if (authority.username) {
        headers.Authorization = `Basic ${Buffer.from(
            `${authority.username}:${authority.password ?? ""}`,
            "utf8",
        ).toString("base64")}`;
    }

    await waitForTurn(authority.url);

    let status: number;
    let body: Buffer;
    try {
        const response = await fetchImpl(authority.url, {
            method: "POST",
            headers,
            body: timestampRequest(digest, imprint, nonce),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        status = response.status;
        body = Buffer.from(await response.arrayBuffer());
    } catch (cause) {
        if (cause instanceof TimestampError) throw cause;
        throw new TimestampError(
            "unreachable",
            "The timestamp authority could not be reached.",
            { cause },
        );
    }
    if (status === 401 || status === 403) {
        throw new TimestampError(
            "unauthorized",
            "The timestamp authority refused the user name or password.",
        );
    }
    if (status < 200 || status >= 300) {
        throw new TimestampError(
            "rejected",
            `The timestamp authority answered with HTTP status ${status}.`,
        );
    }
    if (body.length === 0 || body.length > MAX_RESPONSE_BYTES) {
        throw new TimestampError(
            "invalid_response",
            "The timestamp authority's answer is not a timestamp.",
        );
    }

    try {
        const token = tokenFromResponse(body);
        const info = readTimestampToken(token);
        if (info.digest !== digest || !info.imprint.equals(imprint)) {
            throw new TimestampError(
                "invalid_response",
                "The timestamp does not cover the data that was sent.",
            );
        }
        if (info.nonce && !info.nonce.equals(nonce)) {
            throw new TimestampError(
                "invalid_response",
                "The timestamp answers a different request.",
            );
        }
        return { token, time: info.time };
    } catch (cause) {
        if (cause instanceof TimestampError) throw cause;
        throw new TimestampError(
            "invalid_response",
            "The timestamp authority's answer is not a timestamp.",
            { cause },
        );
    }
}
