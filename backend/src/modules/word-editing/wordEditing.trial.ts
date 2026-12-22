// A trial of editing in desktop Word straight from the browser, on sample
// documents that exist only in this process: no database, no object storage,
// nothing of a user's. It is there to learn what Word on Windows and on Mac
// actually sends before the same protocol is put on real documents.
//
// Off unless WORD_EDIT_TRIAL_TOKEN is set. That token is the whole
// authorization: whoever has the link can edit the samples.

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { Document, Packer, Paragraph, TextRun } from "docx";
import { LOCK_SECONDS, type DavLock, type DavResource } from "./wordEditing.dav";

export const DOCX_TYPE =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const MAX_TRIAL_BYTES = 20 * 1024 * 1024;
const MIN_TOKEN_LENGTH = 32;
const MAX_EVENTS = 300;
const MAX_VERSIONS = 50;

export type TrialVersion = { number: number; size: number; sha256: string; savedAt: Date };

export type TrialEvent = {
    at: string;
    client: string;
    method: string;
    target: string;
    status: number;
    note: string;
    userAgent: string;
};

type TrialDocument = {
    name: string;
    bytes: Buffer;
    sha256: string;
    createdAt: Date;
    modifiedAt: Date;
    versions: TrialVersion[];
    lock: (DavLock & { since: Date; client: string; savedVersion: number | null }) | null;
};

export type SaveOutcome = "new_version" | "same_version" | "unchanged";

const NAMES = ["Zkouska-Windows.docx", "Zkouska-Mac.docx"] as const;

function sha256(bytes: Buffer): string {
    return createHash("sha256").update(bytes).digest("hex");
}

/** Whether the trial is on, and this is its token. */
export function isTrialToken(candidate: string, env: NodeJS.ProcessEnv = process.env): boolean {
    const token = env.WORD_EDIT_TRIAL_TOKEN?.trim() ?? "";
    if (token.length < MIN_TOKEN_LENGTH) return false;
    // Equal-length digests, so the comparison says nothing about the token.
    return timingSafeEqual(
        createHash("sha256").update(candidate).digest(),
        createHash("sha256").update(token).digest(),
    );
}

export function trialEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return (env.WORD_EDIT_TRIAL_TOKEN?.trim().length ?? 0) >= MIN_TOKEN_LENGTH;
}

async function sampleDocument(name: string): Promise<Buffer> {
    const line = (text: string, bold = false) =>
        new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text, bold })] });
    return Packer.toBuffer(
        new Document({
            sections: [
                {
                    children: [
                        line("Zkušební dokument Mike", true),
                        line(`Soubor ${name}. Otevřel se přímo z Mikea.`),
                        line("1. Napiš sem něco a ulož (Ctrl+S nebo Cmd+S)."),
                        line("2. Napiš ještě něco a ulož znovu."),
                        line("3. Zavři Word a podívej se na zkušební stránku."),
                        line("Místo pro text:"),
                    ],
                },
            ],
        }),
    );
}

export class WordEditTrial {
    private documents: Promise<Map<string, TrialDocument>> | null = null;
    private log: TrialEvent[] = [];

    constructor(private readonly now: () => number = () => Date.now()) {}

    private load(): Promise<Map<string, TrialDocument>> {
        this.documents ??= (async () => {
            const loaded = new Map<string, TrialDocument>();
            for (const name of NAMES) {
                const bytes = await sampleDocument(name);
                const at = new Date(this.now());
                const digest = sha256(bytes);
                loaded.set(name, {
                    name,
                    bytes,
                    sha256: digest,
                    createdAt: at,
                    modifiedAt: at,
                    versions: [{ number: 1, size: bytes.length, sha256: digest, savedAt: at }],
                    lock: null,
                });
            }
            return loaded;
        })();
        return this.documents;
    }

    private async find(name: string): Promise<TrialDocument | null> {
        const document = (await this.load()).get(name) ?? null;
        if (document?.lock && document.lock.expiresAt <= this.now()) document.lock = null;
        return document;
    }

    /** Put the samples back as they were and forget what happened. */
    reset(): void {
        this.documents = null;
        this.log = [];
    }

    record(event: Omit<TrialEvent, "at">): void {
        this.log.push({ at: new Date(this.now()).toISOString(), ...event });
        if (this.log.length > MAX_EVENTS) this.log.splice(0, this.log.length - MAX_EVENTS);
    }

    async names(): Promise<string[]> {
        return Array.from((await this.load()).keys());
    }

    async read(name: string): Promise<{ bytes: Buffer; etag: string; modifiedAt: Date } | null> {
        const document = await this.find(name);
        return (
            document && {
                bytes: document.bytes,
                etag: `"${document.sha256}"`,
                modifiedAt: document.modifiedAt,
            }
        );
    }

    async describe(name: string, href: string): Promise<DavResource | null> {
        const document = await this.find(name);
        return (
            document && {
                href,
                name: document.name,
                folder: false,
                contentType: DOCX_TYPE,
                size: document.bytes.length,
                etag: `"${document.sha256}"`,
                createdAt: document.createdAt,
                modifiedAt: document.modifiedAt,
                lock: document.lock,
            }
        );
    }

    /** Reserve the document; null when somebody already has it. */
    async lock(name: string, owner: string, client: string): Promise<DavLock | null> {
        const document = await this.find(name);
        if (!document || document.lock) return null;
        document.lock = {
            token: `opaquelocktoken:${randomUUID()}`,
            owner,
            expiresAt: this.now() + LOCK_SECONDS * 1000,
            since: new Date(this.now()),
            client,
            savedVersion: null,
        };
        return document.lock;
    }

    /** Extend a reservation the caller holds. */
    async refresh(name: string, tokens: string[]): Promise<DavLock | null> {
        const document = await this.find(name);
        if (!document?.lock || !tokens.includes(document.lock.token)) return null;
        document.lock.expiresAt = this.now() + LOCK_SECONDS * 1000;
        return document.lock;
    }

    async unlock(name: string, tokens: string[]): Promise<boolean> {
        const document = await this.find(name);
        if (!document?.lock || !tokens.includes(document.lock.token)) return false;
        document.lock = null;
        return true;
    }

    /** Drop a reservation by hand, whoever holds it. */
    async release(name: string): Promise<boolean> {
        const document = await this.find(name);
        if (!document?.lock) return false;
        document.lock = null;
        return true;
    }

    /**
     * Store what Word saved. The first save of a reservation makes a new
     * version and later ones go into it, so the document as it was opened
     * stays in the history. Bytes that did not change make no version.
     */
    async save(
        name: string,
        bytes: Buffer,
        tokens: string[],
    ): Promise<{ outcome: SaveOutcome; version: number; etag: string } | "locked" | "missing"> {
        const document = await this.find(name);
        if (!document) return "missing";
        const { lock } = document;
        if (lock && !tokens.includes(lock.token)) return "locked";
        const digest = sha256(bytes);
        const etag = `"${digest}"`;
        const latest = document.versions[document.versions.length - 1];
        if (digest === document.sha256)
            return { outcome: "unchanged", version: latest.number, etag };

        const savedAt = new Date(this.now());
        document.bytes = bytes;
        document.sha256 = digest;
        document.modifiedAt = savedAt;
        const saved = { size: bytes.length, sha256: digest, savedAt };
        if (lock && lock.savedVersion === latest.number) {
            Object.assign(latest, saved);
            return { outcome: "same_version", version: latest.number, etag };
        }
        const version = latest.number + 1;
        document.versions.push({ number: version, ...saved });
        if (document.versions.length > MAX_VERSIONS) document.versions.shift();
        if (lock) lock.savedVersion = version;
        return { outcome: "new_version", version, etag };
    }

    /** Everything the trial page shows. Never includes a lock token. */
    async state() {
        const documents = [];
        for (const name of await this.names()) {
            const document = await this.find(name);
            if (!document) continue;
            documents.push({
                name,
                size: document.bytes.length,
                versions: document.versions.map(({ number, size, savedAt }) => ({
                    number,
                    size,
                    saved_at: savedAt.toISOString(),
                })),
                lock: document.lock && {
                    owner: document.lock.owner,
                    client: document.lock.client,
                    since: document.lock.since.toISOString(),
                    expires_at: new Date(document.lock.expiresAt).toISOString(),
                },
            });
        }
        return { documents, events: this.log };
    }
}

export const wordEditTrial = new WordEditTrial();
