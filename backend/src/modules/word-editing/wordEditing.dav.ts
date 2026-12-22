// The WebDAV vocabulary desktop Word needs to edit a file in place: reading
// what it asks for (LOCK, PROPFIND, PROPPATCH bodies; If and Lock-Token
// headers) and writing the XML it expects back. No storage and no HTTP here.
//
// Word opens a file read-only unless the server advertises class 2 (locking)
// and its LOCK succeeds, so a lock is not optional.

import { XMLParser } from "fast-xml-parser";

/** The methods answered on a document; the same list goes into Allow. */
export const DOCUMENT_METHODS =
    "OPTIONS, GET, HEAD, PUT, PROPFIND, PROPPATCH, LOCK, UNLOCK";
export const FOLDER_METHODS = "OPTIONS, GET, HEAD, PROPFIND";

/**
 * How long a reservation lasts without a refresh. Whatever the client asks
 * for, it gets this: Word 2509 and later is reported to refresh only about
 * every 43 minutes regardless of the timeout, so a shorter lock would run out
 * under an open document.
 */
export const LOCK_SECONDS = 3600;

export type DavLock = {
    token: string;
    /** What the client called itself in the LOCK body, as plain text. */
    owner: string;
    expiresAt: number;
};

export type DavResource = {
    href: string;
    name: string;
    folder: boolean;
    contentType?: string;
    size?: number;
    etag?: string;
    createdAt: Date;
    modifiedAt: Date;
    lock?: DavLock | null;
};

export type PropertyName = { namespace: string; name: string };

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    preserveOrder: false,
    processEntities: false,
    parseTagValue: false,
});

type XmlNode = Record<string, unknown>;

function isNode(value: unknown): value is XmlNode {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Prefix → namespace, for the declarations on this element and above it. */
function withDeclarations(scope: Map<string, string>, node: XmlNode) {
    const next = new Map(scope);
    for (const [key, value] of Object.entries(node)) {
        if (key === "@xmlns") next.set("", String(value));
        else if (key.startsWith("@xmlns:")) next.set(key.slice(7), String(value));
    }
    return next;
}

type Element = { namespace: string; name: string; node: XmlNode; scope: Map<string, string> };

function children(node: XmlNode, scope: Map<string, string>): Element[] {
    const found: Element[] = [];
    for (const [tag, value] of Object.entries(node)) {
        if (tag.startsWith("@") || tag.startsWith("#") || tag.startsWith("?")) continue;
        for (const item of Array.isArray(value) ? value : [value]) {
            const child = isNode(item) ? item : { "#text": item };
            const inner = withDeclarations(scope, child);
            const colon = tag.indexOf(":");
            const prefix = colon < 0 ? "" : tag.slice(0, colon);
            found.push({
                namespace: inner.get(prefix) ?? "",
                name: colon < 0 ? tag : tag.slice(colon + 1),
                node: child,
                scope: inner,
            });
        }
    }
    return found;
}

function root(xml: string): Element | null {
    if (!xml.trim()) return null;
    try {
        const parsed: unknown = parser.parse(xml);
        return isNode(parsed) ? (children(parsed, new Map())[0] ?? null) : null;
    } catch {
        return null;
    }
}

function textOf(node: XmlNode): string {
    return Object.entries(node)
        .filter(([key]) => !key.startsWith("@"))
        .map(([key, value]) =>
            key === "#text"
                ? String(value ?? "")
                : (Array.isArray(value) ? value : [value])
                      .map((item) => (isNode(item) ? textOf(item) : String(item ?? "")))
                      .join(" "),
        )
        .join(" ")
        .trim();
}

/** The five entities XML defines itself; the parser expands none, ever. */
function decodeEntities(value: string): string {
    const known: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
    return value.replace(/&(lt|gt|quot|apos|amp);/g, (_match, name: string) => known[name]);
}

/** The properties a PROPFIND names, or null when it wants all of them. */
export function requestedProperties(xml: string): PropertyName[] | null {
    const find = root(xml);
    if (find?.name !== "propfind") return null;
    const prop = children(find.node, find.scope).find((item) => item.name === "prop");
    if (!prop) return null;
    return children(prop.node, prop.scope).map(({ namespace, name }) => ({ namespace, name }));
}

/** The properties a PROPPATCH sets or removes. */
export function patchedProperties(xml: string): PropertyName[] {
    const update = root(xml);
    if (update?.name !== "propertyupdate") return [];
    return children(update.node, update.scope)
        .filter((item) => item.name === "set" || item.name === "remove")
        .flatMap((item) => children(item.node, item.scope))
        .filter((item) => item.name === "prop")
        .flatMap((item) => children(item.node, item.scope))
        .map(({ namespace, name }) => ({ namespace, name }));
}

/** A LOCK body asks for a new lock; null means it is not a lock request. */
export function requestedLock(xml: string): { owner: string; shared: boolean } | null {
    const info = root(xml);
    if (info?.name !== "lockinfo") return null;
    const parts = children(info.node, info.scope);
    const owner = parts.find((item) => item.name === "owner");
    const scope = parts.find((item) => item.name === "lockscope");
    return {
        owner: owner ? decodeEntities(textOf(owner.node)).slice(0, 200) : "",
        shared: !!scope && children(scope.node, scope.scope).some((item) => item.name === "shared"),
    };
}

/** Lock tokens presented in an If or a Lock-Token header. */
export function presentedLockTokens(...headers: Array<string | undefined>): string[] {
    return headers.flatMap((header) =>
        Array.from((header ?? "").matchAll(/<(opaquelocktoken:[^>\s]{1,200})>/gi), (match) => match[1]),
    );
}

export function escapeXml(value: string): string {
    return value
        // Characters XML 1.0 cannot carry at all, escaped or not.
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function activeLock(resource: DavResource, now: number): string {
    const { lock } = resource;
    if (!lock) return "";
    const seconds = Math.max(0, Math.round((lock.expiresAt - now) / 1000));
    return (
        "<D:activelock><D:locktype><D:write/></D:locktype>" +
        "<D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth>" +
        `<D:owner>${escapeXml(lock.owner)}</D:owner>` +
        `<D:timeout>Second-${seconds}</D:timeout>` +
        `<D:locktoken><D:href>${escapeXml(lock.token)}</D:href></D:locktoken>` +
        `<D:lockroot><D:href>${escapeXml(resource.href)}</D:href></D:lockroot></D:activelock>`
    );
}

/** The live properties of a resource, by local name in the DAV: namespace. */
function properties(resource: DavResource, now: number): Map<string, string> {
    const values = new Map<string, string>([
        ["displayname", escapeXml(resource.name)],
        ["resourcetype", resource.folder ? "<D:collection/>" : ""],
        ["creationdate", resource.createdAt.toISOString()],
        ["getlastmodified", resource.modifiedAt.toUTCString()],
    ]);
    if (!resource.folder) {
        values.set("getcontenttype", escapeXml(resource.contentType ?? "application/octet-stream"));
        values.set("getcontentlength", String(resource.size ?? 0));
        values.set("getetag", escapeXml(resource.etag ?? ""));
        values.set(
            "supportedlock",
            "<D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>",
        );
        values.set("lockdiscovery", activeLock(resource, now));
    }
    return values;
}

const XML = '<?xml version="1.0" encoding="utf-8"?>';

function propstat(body: string, status: string): string {
    return `<D:propstat><D:prop>${body}</D:prop><D:status>HTTP/1.1 ${status}</D:status></D:propstat>`;
}

/** An empty element for a property, in whatever namespace it came from. */
function emptyProperty({ namespace, name }: PropertyName): string {
    // The name came from a parsed document, but never echo anything that is
    // not a plain XML name.
    if (!/^[A-Za-z_][\w.-]*$/.test(name)) return "";
    if (namespace === "DAV:") return `<D:${name}/>`;
    return `<${name} xmlns="${escapeXml(namespace)}"/>`;
}

/** 207 body for PROPFIND over the given resources. */
export function multistatus(
    resources: DavResource[],
    requested: PropertyName[] | null,
    now: number,
): string {
    const responses = resources.map((resource) => {
        const known = properties(resource, now);
        const wanted =
            requested ?? Array.from(known.keys(), (name) => ({ namespace: "DAV:", name }));
        const found = wanted.filter((item) => item.namespace === "DAV:" && known.has(item.name));
        const missing = wanted.filter((item) => !found.includes(item));
        return (
            `<D:response><D:href>${escapeXml(resource.href)}</D:href>` +
            (found.length
                ? propstat(
                      found.map(({ name }) => `<D:${name}>${known.get(name)}</D:${name}>`).join(""),
                      "200 OK",
                  )
                : "") +
            (missing.length ? propstat(missing.map(emptyProperty).join(""), "404 Not Found") : "") +
            "</D:response>"
        );
    });
    return `${XML}<D:multistatus xmlns:D="DAV:">${responses.join("")}</D:multistatus>`;
}

/**
 * 207 body for PROPPATCH. Word sets Windows file times after a save; they are
 * accepted and not kept, because a refusal can surface as a failed save.
 */
export function patchAccepted(href: string, patched: PropertyName[]): string {
    return (
        `${XML}<D:multistatus xmlns:D="DAV:"><D:response><D:href>${escapeXml(href)}</D:href>` +
        `${propstat(patched.map(emptyProperty).join(""), "200 OK")}</D:response></D:multistatus>`
    );
}

/** Body of a successful LOCK. */
export function lockGranted(resource: DavResource, now: number): string {
    return `${XML}<D:prop xmlns:D="DAV:"><D:lockdiscovery>${activeLock(resource, now)}</D:lockdiscovery></D:prop>`;
}

/** Body of 423: names the resource whose lock is in the way. */
export function lockedError(href: string): string {
    return `${XML}<D:error xmlns:D="DAV:"><D:lock-token-submitted><D:href>${escapeXml(href)}</D:href></D:lock-token-submitted></D:error>`;
}
