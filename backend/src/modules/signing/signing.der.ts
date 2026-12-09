// Minimal DER writer and reader for the CMS and RFC 3161 structures the
// signing module builds. Signatures cover exact bytes, so the structures are
// assembled here byte for byte instead of through an object model that might
// re-encode a certificate or reorder a SET.

export const TAG = {
    BOOLEAN: 0x01,
    INTEGER: 0x02,
    BIT_STRING: 0x03,
    OCTET_STRING: 0x04,
    NULL: 0x05,
    OID: 0x06,
    SEQUENCE: 0x30,
    SET: 0x31,
} as const;

function lengthBytes(length: number): Buffer {
    if (length < 0x80) return Buffer.from([length]);
    const bytes: number[] = [];
    let rest = length;
    while (rest > 0) {
        bytes.unshift(rest & 0xff);
        rest = Math.floor(rest / 256);
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** One TLV: `tag`, the DER length, then the concatenated contents. */
export function der(tag: number, ...contents: Uint8Array[]): Buffer {
    const body = Buffer.concat(contents);
    return Buffer.concat([Buffer.from([tag]), lengthBytes(body.length), body]);
}

export function sequence(...contents: Uint8Array[]): Buffer {
    return der(TAG.SEQUENCE, ...contents);
}

/** A SET OF: DER orders the members by their encodings. */
export function setOf(...members: Uint8Array[]): Buffer {
    return der(TAG.SET, ...sortedForSet(members));
}

export function sortedForSet(members: Uint8Array[]): Buffer[] {
    return members.map((m) => Buffer.from(m)).sort(Buffer.compare);
}

export function oid(dotted: string): Buffer {
    const parts = dotted.split(".").map((part) => BigInt(part));
    const bytes: number[] = [Number(parts[0] * 40n + parts[1])];
    for (const part of parts.slice(2)) {
        const chunk: number[] = [Number(part & 0x7fn)];
        let rest = part >> 7n;
        while (rest > 0n) {
            chunk.unshift(Number(rest & 0x7fn) | 0x80);
            rest >>= 7n;
        }
        bytes.push(...chunk);
    }
    return der(TAG.OID, Buffer.from(bytes));
}

export function octetString(bytes: Uint8Array): Buffer {
    return der(TAG.OCTET_STRING, bytes);
}

/** A non-negative INTEGER from big-endian magnitude bytes. */
export function unsignedInteger(magnitude: Uint8Array): Buffer {
    let start = 0;
    while (start < magnitude.length - 1 && magnitude[start] === 0) start += 1;
    const trimmed = Buffer.from(magnitude.subarray(start));
    const body =
        trimmed.length === 0
            ? Buffer.from([0])
            : trimmed[0] & 0x80
              ? Buffer.concat([Buffer.from([0]), trimmed])
              : trimmed;
    return der(TAG.INTEGER, body);
}

export function smallInteger(value: number): Buffer {
    return unsignedInteger(Buffer.from([value]));
}

export const derNull = Buffer.from([TAG.NULL, 0x00]);
export const derTrue = Buffer.from([TAG.BOOLEAN, 0x01, 0xff]);

/** `[n]` context tag, constructed (EXPLICIT wrapper or IMPLICIT SET/SEQUENCE). */
export function contextConstructed(n: number, ...contents: Uint8Array[]): Buffer {
    return der(0xa0 | n, ...contents);
}

export type DerNode = {
    tag: number;
    /** The whole TLV. */
    raw: Buffer;
    /** The contents without tag and length. */
    value: Buffer;
};

export class DerParseError extends Error {}

/** Reads the TLV that starts at `offset`. */
export function readNode(bytes: Uint8Array, offset = 0): DerNode & { end: number } {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (offset + 2 > buffer.length) throw new DerParseError("truncated DER");
    const tag = buffer[offset];
    if ((tag & 0x1f) === 0x1f) throw new DerParseError("multi-byte tag");
    let cursor = offset + 1;
    let length = buffer[cursor];
    cursor += 1;
    if (length & 0x80) {
        const count = length & 0x7f;
        if (count === 0 || count > 4 || cursor + count > buffer.length)
            throw new DerParseError("unsupported DER length");
        length = 0;
        for (let i = 0; i < count; i += 1) {
            length = length * 256 + buffer[cursor + i];
        }
        cursor += count;
    }
    const end = cursor + length;
    if (end > buffer.length) throw new DerParseError("truncated DER");
    return {
        tag,
        raw: buffer.subarray(offset, end),
        value: buffer.subarray(cursor, end),
        end,
    };
}

/** The direct children of a constructed TLV's contents. */
export function children(contents: Uint8Array): DerNode[] {
    const nodes: DerNode[] = [];
    let offset = 0;
    while (offset < contents.length) {
        const node = readNode(contents, offset);
        nodes.push({ tag: node.tag, raw: node.raw, value: node.value });
        offset = node.end;
    }
    return nodes;
}

export function decodeOid(value: Uint8Array): string {
    if (value.length === 0) throw new DerParseError("empty OID");
    const parts: bigint[] = [];
    let current = 0n;
    for (const byte of value) {
        current = (current << 7n) | BigInt(byte & 0x7f);
        if (!(byte & 0x80)) {
            parts.push(current);
            current = 0n;
        }
    }
    const first = parts[0];
    const head = first < 40n ? 0n : first < 80n ? 1n : 2n;
    return [head, first - head * 40n, ...parts.slice(1)].join(".");
}
