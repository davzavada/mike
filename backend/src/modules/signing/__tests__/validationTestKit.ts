// Fixtures for validating signatures: a small public key infrastructure with
// a timestamp authority that signs its tokens, an OCSP responder, revocation
// lists, and the trusted lists that name them.

import {
    X509Certificate,
    createHash,
    sign,
    type KeyObject,
} from "node:crypto";
import {
    TAG,
    children,
    contextConstructed,
    der,
    derNull,
    octetString,
    oid,
    readNode,
    sequence,
    setOf,
    smallInteger,
} from "../signing.der";
import type { Timestamper } from "../signing.pdf";
import type { SigningIdentity } from "../signing.pkcs12";
import type { CrlFetch, OcspFetch } from "../signing.revocation";
import type { TrustedListFetch } from "../signing.trust";
import { LIST_OF_TRUSTED_LISTS_URL } from "../signing.trust";
import { makeCertificate, makeKeyPair, type KeyKind } from "./signingTestKit";

export const OID_TIME_STAMPING = "1.3.6.1.5.5.7.3.8";
export const OID_OCSP_SIGNING = "1.3.6.1.5.5.7.3.9";

export type Holder = {
    name: string;
    certificate: Buffer;
    x509: X509Certificate;
    privateKey: KeyObject;
};

type IssueOptions = Omit<
    Parameters<typeof makeCertificate>[0],
    "subject" | "issuer" | "publicKey" | "signerKey"
> & { kind?: KeyKind };

// Fixed dates, so a test's outcome does not depend on the day it runs.
const VALIDITY = {
    notBefore: new Date("2020-01-01T00:00:00Z"),
    notAfter: new Date("2040-01-01T00:00:00Z"),
};

/** A self-issued certification authority. */
export function makeAuthority(name: string, options: IssueOptions = {}): Holder {
    const keys = makeKeyPair("rsa");
    const certificate = makeCertificate({
        ca: true,
        ...VALIDITY,
        ...options,
        subject: name,
        issuer: name,
        publicKey: keys.publicKey,
        signerKey: keys.privateKey,
    });
    return {
        name,
        certificate,
        x509: new X509Certificate(certificate),
        privateKey: keys.privateKey,
    };
}

/** A certificate `issuer` issues for a fresh key. */
export function issue(issuer: Holder, name: string, options: IssueOptions = {}): Holder {
    const { kind, ...rest } = options;
    const keys = makeKeyPair(kind ?? "rsa");
    const certificate = makeCertificate({
        ...VALIDITY,
        ...rest,
        subject: name,
        issuer: issuer.name,
        publicKey: keys.publicKey,
        signerKey: issuer.privateKey,
    });
    return {
        name,
        certificate,
        x509: new X509Certificate(certificate),
        privateKey: keys.privateKey,
    };
}

export function identityOf(holder: Holder, chain: Holder[] = []): SigningIdentity {
    return {
        privateKey: holder.privateKey,
        certificate: holder.certificate,
        chain: chain.map((entry) => entry.certificate),
    };
}

function signatureAlgorithm(key: KeyObject): Buffer {
    return key.asymmetricKeyType === "ec"
        ? sequence(oid("1.2.840.10045.4.3.2"))
        : sequence(oid("1.2.840.113549.1.1.11"), derNull);
}

function signWith(key: KeyObject, data: Uint8Array): Buffer {
    return sign(
        "sha256",
        data,
        key.asymmetricKeyType === "ec" ? { key, dsaEncoding: "der" } : key,
    );
}

function generalizedTime(date: Date): Buffer {
    const text = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    return der(0x18, Buffer.from(`${text}Z`, "latin1"));
}

/** The fields of a certificate's body, without the explicit version. */
function bodyOf(certificate: Uint8Array) {
    const fields = children(children(readNode(certificate).value)[0].value);
    return fields[0].tag === 0xa0 ? fields.slice(1) : fields;
}

const OID_SIGNED_DATA = "1.2.840.113549.1.7.2";
const OID_TST_INFO = "1.2.840.113549.1.9.16.1.4";
const OID_CONTENT_TYPE = "1.2.840.113549.1.9.3";
const OID_MESSAGE_DIGEST = "1.2.840.113549.1.9.4";
const SHA256 = sequence(oid("2.16.840.1.101.3.4.2.1"), derNull);

/**
 * A timestamp authority that signs its tokens with `unit`'s key, as a real
 * one does. `carried` are the other certificates it puts into the token.
 */
export function signingTimestamper(
    unit: Holder,
    options: { time: Date; carried?: Holder[]; wrongImprint?: boolean },
): Timestamper {
    return async (digest) => {
        const tstInfo = sequence(
            smallInteger(1),
            oid("1.2.3.4.1"),
            sequence(
                SHA256,
                octetString(
                    options.wrongImprint
                        ? createHash("sha256").update("other").digest()
                        : digest,
                ),
            ),
            smallInteger(7),
            generalizedTime(options.time),
        );
        const attribute = (type: string, value: Uint8Array) =>
            sequence(oid(type), setOf(value));
        const attributes = [
            attribute(OID_CONTENT_TYPE, oid(OID_TST_INFO)),
            attribute(
                OID_MESSAGE_DIGEST,
                octetString(createHash("sha256").update(tstInfo).digest()),
            ),
        ];
        const [serial, , issuer] = bodyOf(unit.certificate);
        const signerInfo = sequence(
            smallInteger(1),
            sequence(issuer.raw, serial.raw),
            SHA256,
            contextConstructed(0, ...attributes),
            signatureAlgorithm(unit.privateKey),
            octetString(signWith(unit.privateKey, der(TAG.SET, ...attributes))),
        );
        return sequence(
            oid(OID_SIGNED_DATA),
            contextConstructed(
                0,
                sequence(
                    smallInteger(3),
                    setOf(SHA256),
                    sequence(
                        oid(OID_TST_INFO),
                        contextConstructed(0, octetString(tstInfo)),
                    ),
                    contextConstructed(
                        0,
                        unit.certificate,
                        ...(options.carried ?? []).map((entry) => entry.certificate),
                    ),
                    setOf(signerInfo),
                ),
            ),
        );
    };
}

// ---------------------------------------------------------------------------
// OCSP
// ---------------------------------------------------------------------------

export type OcspAnswer = "good" | "unknown" | { revokedAt: Date };

export type FakeResponder = {
    fetch: OcspFetch;
    requests: string[];
    /** What to answer for a certificate; "good" unless set. */
    answers: Map<string, OcspAnswer>;
};

/**
 * An OCSP responder for the certificates of one authority. It signs with
 * `signer` (the authority itself unless given) and carries `signer`'s
 * certificate when it is a delegate.
 */
export function fakeResponder(
    authority: Holder,
    options: {
        signer?: Holder;
        producedAt?: Date;
        /** When the answer says it stops being current; none when left out. */
        nextUpdate?: Date;
        /** Since when the responder keeps the status of expired certificates. */
        keptSince?: Date;
        /** Reply with an OCSP error status instead of an answer. */
        refuse?: boolean;
        down?: boolean;
    } = {},
): FakeResponder {
    const requests: string[] = [];
    const answers = new Map<string, OcspAnswer>();
    const signer = options.signer ?? authority;
    const fetch: OcspFetch = async (url, request) => {
        requests.push(url);
        if (options.down) throw new Error("connect ECONNREFUSED");
        if (options.refuse) return sequence(der(0x0a, Buffer.from([6])));
        const certId = children(
            children(
                children(children(children(readNode(request).value)[0].value)[0].value)[0]
                    .value,
            )[0].value,
        );
        const serial = certId[3].value.toString("hex").replace(/^00/, "");
        const answer = answers.get(serial.toUpperCase()) ?? "good";
        const producedAt = options.producedAt ?? new Date();
        const status =
            answer === "good"
                ? der(0x80)
                : answer === "unknown"
                  ? der(0x82)
                  : der(0xa1, generalizedTime(answer.revokedAt));
        const keyHash = createHash("sha1")
            .update(children(bodyOf(signer.certificate)[5].value)[1].value.subarray(1))
            .digest();
        const data = sequence(
            contextConstructed(2, octetString(keyHash)),
            generalizedTime(producedAt),
            sequence(
                sequence(
                    sequence(...certId.map((node) => node.raw)),
                    status,
                    generalizedTime(producedAt),
                    ...(options.nextUpdate
                        ? [contextConstructed(0, generalizedTime(options.nextUpdate))]
                        : []),
                    ...(options.keptSince
                        ? [
                              contextConstructed(
                                  1,
                                  sequence(
                                      sequence(
                                          oid("1.3.6.1.5.5.7.48.1.6"),
                                          octetString(generalizedTime(options.keptSince)),
                                      ),
                                  ),
                              ),
                          ]
                        : []),
                ),
            ),
        );
        const basic = sequence(
            data,
            signatureAlgorithm(signer.privateKey),
            der(TAG.BIT_STRING, Buffer.from([0]), signWith(signer.privateKey, data)),
            ...(signer === authority
                ? []
                : [contextConstructed(0, sequence(signer.certificate))]),
        );
        return sequence(
            der(0x0a, Buffer.from([0])),
            contextConstructed(
                0,
                sequence(oid("1.3.6.1.5.5.7.48.1.1"), octetString(basic)),
            ),
        );
    };
    return { fetch, requests, answers };
}

/** Routes each OCSP request to the responder at its address. */
export function ocspNetwork(responders: Record<string, FakeResponder>): OcspFetch {
    return async (url, request) => {
        const responder = responders[url];
        if (!responder) throw new Error(`no responder at ${url}`);
        return responder.fetch(url, request);
    };
}

// ---------------------------------------------------------------------------
// Revocation lists
// ---------------------------------------------------------------------------

export type FakeCrl = {
    fetch: CrlFetch;
    requests: string[];
    /** The certificates the list names, with when each was revoked. */
    revoked: Map<Holder, Date>;
};

/**
 * The list of revoked certificates `authority` publishes, signed by `signer`
 * (the authority itself unless given).
 */
export function fakeCrl(
    authority: Holder,
    options: {
        signer?: Holder;
        thisUpdate?: Date;
        /** A day after `thisUpdate` unless given; null leaves it out. */
        nextUpdate?: Date | null;
        /** Since when the list keeps certificates that have expired. */
        keptSince?: Date;
        pem?: boolean;
        down?: boolean;
    } = {},
): FakeCrl {
    const requests: string[] = [];
    const revoked = new Map<Holder, Date>();
    const signer = options.signer ?? authority;
    const fetch: CrlFetch = async (url) => {
        requests.push(url);
        if (options.down) throw new Error("connect ECONNREFUSED");
        const thisUpdate = options.thisUpdate ?? new Date();
        const nextUpdate =
            options.nextUpdate === undefined
                ? new Date(thisUpdate.getTime() + 86_400_000)
                : options.nextUpdate;
        const body = sequence(
            smallInteger(1),
            signatureAlgorithm(signer.privateKey),
            bodyOf(authority.certificate)[4].raw,
            generalizedTime(thisUpdate),
            ...(nextUpdate ? [generalizedTime(nextUpdate)] : []),
            ...(revoked.size > 0
                ? [
                      sequence(
                          ...[...revoked].map(([holder, at]) =>
                              sequence(
                                  bodyOf(holder.certificate)[0].raw,
                                  generalizedTime(at),
                              ),
                          ),
                      ),
                  ]
                : []),
            ...(options.keptSince
                ? [
                      contextConstructed(
                          0,
                          sequence(
                              sequence(
                                  oid("2.5.29.60"),
                                  octetString(generalizedTime(options.keptSince)),
                              ),
                          ),
                      ),
                  ]
                : []),
        );
        const list = sequence(
            body,
            signatureAlgorithm(signer.privateKey),
            der(TAG.BIT_STRING, Buffer.from([0]), signWith(signer.privateKey, body)),
        );
        if (!options.pem) return list;
        return Buffer.from(
            `-----BEGIN X509 CRL-----\n${list.toString("base64")}\n-----END X509 CRL-----\n`,
            "latin1",
        );
    };
    return { fetch, requests, revoked };
}

/** Serves each revocation list at its address. */
export function crlNetwork(lists: Record<string, FakeCrl>): CrlFetch {
    return async (url) => {
        const list = lists[url];
        if (!list) throw new Error(`no list at ${url}`);
        return list.fetch(url);
    };
}

// ---------------------------------------------------------------------------
// Trusted lists
// ---------------------------------------------------------------------------

export type ListedService = {
    provider?: string;
    name?: string;
    /** "CA/QC", "TSA/QTST", … */
    type: string;
    status?: string;
    since?: string;
    /** Earlier status periods. */
    history?: { status: string; since: string }[];
    purposes?: string[];
    certificates: Holder[];
};

const escapeXml = (text: string) =>
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function trustedListXml(territory: string, services: ListedService[]): string {
    const status = (value: string) =>
        `http://uri.etsi.org/TrstSvc/TrustedList/Svcstatus/${value}`;
    const entries = services
        .map(
            (service) => `
<TrustServiceProvider>
 <TSPInformation><TSPName>
  <Name xml:lang="cs">${escapeXml(service.provider ?? "Poskytovatel")} (cs)</Name>
  <Name xml:lang="en">${escapeXml(service.provider ?? "Provider")}</Name>
 </TSPName></TSPInformation>
 <TSPServices><TSPService>
  <ServiceInformation>
   <ServiceTypeIdentifier>http://uri.etsi.org/TrstSvc/Svctype/${service.type}</ServiceTypeIdentifier>
   <ServiceName><Name xml:lang="en">${escapeXml(service.name ?? "Service")}</Name></ServiceName>
   <ServiceDigitalIdentity>${service.certificates
       .map(
           (holder) =>
               `<DigitalId><X509Certificate>${holder.certificate.toString("base64")}</X509Certificate></DigitalId><DigitalId><X509SubjectName>CN=${escapeXml(holder.name)}</X509SubjectName></DigitalId>`,
       )
       .join("")}</ServiceDigitalIdentity>
   <ServiceStatus>${status(service.status ?? "granted")}</ServiceStatus>
   <StatusStartingTime>${service.since ?? "2016-07-01T00:00:00Z"}</StatusStartingTime>
   ${
       service.purposes
           ? `<ServiceInformationExtensions>${service.purposes
                 .map(
                     (purpose) =>
                         `<Extension Critical="true"><AdditionalServiceInformation><URI xml:lang="en">http://uri.etsi.org/TrstSvc/TrustedList/SvcInfoExt/${purpose}</URI></AdditionalServiceInformation></Extension>`,
                 )
                 .join("")}</ServiceInformationExtensions>`
           : ""
   }
  </ServiceInformation>
  ${
      service.history
          ? `<ServiceHistory>${service.history
                .map(
                    (period) =>
                        `<ServiceHistoryInstance><ServiceStatus>${status(period.status)}</ServiceStatus><StatusStartingTime>${period.since}</StatusStartingTime></ServiceHistoryInstance>`,
                )
                .join("")}</ServiceHistory>`
          : ""
  }
 </TSPService></TSPServices>
</TrustServiceProvider>`,
        )
        .join("");
    return `<?xml version="1.0" encoding="UTF-8"?>
<TrustServiceStatusList xmlns="http://uri.etsi.org/02231/v2#" TSLTag="http://uri.etsi.org/19612/TSLTag">
<SchemeInformation><SchemeTerritory>${territory}</SchemeTerritory></SchemeInformation>
<TrustServiceProviderList>${entries}</TrustServiceProviderList>
</TrustServiceStatusList>`;
}

export function listOfListsXml(
    pointers: { territory: string; location: string; mime?: string }[],
): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<TrustServiceStatusList xmlns="http://uri.etsi.org/02231/v2#" xmlns:ns3="http://uri.etsi.org/02231/v2/additionaltypes#">
<SchemeInformation><SchemeTerritory>EU</SchemeTerritory>
<PointersToOtherTSL>${pointers
        .map(
            (pointer) => `<OtherTSLPointer>
 <TSLLocation>${pointer.location}</TSLLocation>
 <AdditionalInformation>
  <OtherInformation><TSLType>http://uri.etsi.org/TrstSvc/TrustedList/TSLType/EUgeneric</TSLType></OtherInformation>
  <OtherInformation><SchemeTerritory>${pointer.territory}</SchemeTerritory></OtherInformation>
  <OtherInformation><ns3:MimeType>${pointer.mime ?? "application/vnd.etsi.tsl+xml"}</ns3:MimeType></OtherInformation>
 </AdditionalInformation>
</OtherTSLPointer>`,
        )
        .join("")}</PointersToOtherTSL>
</SchemeInformation>
</TrustServiceStatusList>`;
}

export type FakeLists = { fetch: TrustedListFetch; requests: string[] };

/** Serves a list of lists pointing at one list per country. */
export function fakeLists(
    countries: Record<string, ListedService[] | "down">,
    options: { down?: boolean; insecure?: string[] } = {},
): FakeLists {
    const requests: string[] = [];
    const location = (territory: string) =>
        `${options.insecure?.includes(territory) ? "http" : "https"}://lists.example/${territory}.xml`;
    const fetch: TrustedListFetch = async (url) => {
        requests.push(url);
        if (options.down) throw new Error("unreachable");
        if (url === LIST_OF_TRUSTED_LISTS_URL)
            return listOfListsXml([
                { territory: "EU", location: LIST_OF_TRUSTED_LISTS_URL },
                ...Object.keys(countries).map((territory) => ({
                    territory,
                    location: location(territory),
                })),
            ]);
        for (const [territory, services] of Object.entries(countries)) {
            if (url !== location(territory)) continue;
            if (services === "down") throw new Error("unreachable");
            return trustedListXml(territory, services);
        }
        throw new Error(`no list at ${url}`);
    };
    return { fetch, requests };
}
