/**
 * DOCX tracked-changes helpers.
 *
 * `applyTrackedEdits` rewrites a .docx so that the requested substitutions
 * appear as `<w:ins>` / `<w:del>` tracked changes rather than direct text
 * replacements. `resolveTrackedChange` accepts or rejects one change by
 * its `w:id`, producing a new .docx with only that change collapsed.
 *
 * Only text inside `<w:p><w:r><w:t>` is considered. Headers, footers,
 * comments, footnotes are left alone. Pre-existing tracked changes in the
 * paragraph are presented to the matcher in *accepted view*: w:ins runs are
 * treated as normal text, w:del wrappers are invisible. When a new edit's
 * range lands on runs inside a pre-existing w:ins, the wrapper is dropped
 * (accepting that insertion) before the new change is emitted.
 */

import JSZip from "jszip";
import { XMLParser, XMLBuilder } from "fast-xml-parser";

// ---------------------------------------------------------------------------
// JSZip path helpers
// ---------------------------------------------------------------------------
//
// Some older Windows/Word archives store entries with backslash path
// separators (e.g. `word\document.xml`) even though the zip spec requires
// forward slashes. JSZip looks up entries by exact string, so
// `zip.file("word/document.xml")` misses those files. These helpers accept
// the canonical forward-slash form and transparently fall back to the
// backslash variant for both reads and writes.

function getZipEntry(zip: JSZip, pathSlash: string) {
    const direct = zip.file(pathSlash);
    if (direct) return direct;
    return zip.file(pathSlash.replace(/\//g, "\\"));
}

function setZipEntry(
    zip: JSZip,
    pathSlash: string,
    content: string | Buffer,
): void {
    const backslash = pathSlash.replace(/\//g, "\\");
    // If the archive already stores the entry under backslashes, keep it
    // there so we don't emit both variants side by side.
    if (!zip.file(pathSlash) && zip.file(backslash)) {
        zip.file(backslash, content);
        return;
    }
    zip.file(pathSlash, content);
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface EditInput {
    find: string;
    replace: string;
    context_before: string;
    context_after: string;
    reason?: string;
}

export interface AppliedChange {
    id: string;
    delId?: string;
    insId?: string;
    deletedText: string;
    insertedText: string;
    contextBefore: string;
    contextAfter: string;
    reason?: string;
    /** A formatting change: the alignment or font it set, on how many paragraphs. */
    format?: { alignment?: ParagraphAlignment; font?: string; paragraphs: number };
}

export interface EditError {
    index: number;
    reason: string;
}

export interface ApplyTrackedEditsResult {
    bytes: Buffer;
    changes: AppliedChange[];
    errors: EditError[];
}

// ---------------------------------------------------------------------------
// Preserve-order tree helpers
// ---------------------------------------------------------------------------

type XNode = Record<string, unknown>;

const ATTR_KEY = ":@";
const TEXT_KEY = "#text";

function elName(n: unknown): string | null {
    if (!n || typeof n !== "object") return null;
    for (const k of Object.keys(n as XNode)) {
        if (k === ATTR_KEY || k === TEXT_KEY) continue;
        return k;
    }
    return null;
}

function isTextNode(n: unknown): n is { [TEXT_KEY]: string } {
    if (!n || typeof n !== "object") return false;
    const obj = n as XNode;
    return TEXT_KEY in obj && elName(n) === null;
}

function elChildren(n: unknown): XNode[] {
    const name = elName(n);
    if (!name) return [];
    const v = (n as XNode)[name];
    return Array.isArray(v) ? (v as XNode[]) : [];
}

function setChildren(n: XNode, children: XNode[]): void {
    const name = elName(n);
    if (!name) return;
    n[name] = children;
}

function elAttrs(n: unknown): Record<string, string> {
    if (!n || typeof n !== "object") return {};
    const a = (n as XNode)[ATTR_KEY];
    return (a as Record<string, string>) ?? {};
}

function makeEl(
    name: string,
    children: XNode[] = [],
    attrs?: Record<string, string>,
): XNode {
    const el: XNode = { [name]: children };
    if (attrs) {
        const attrObj: Record<string, string> = {};
        for (const [k, v] of Object.entries(attrs)) {
            attrObj[`@_${k}`] = v;
        }
        el[ATTR_KEY] = attrObj;
    }
    return el;
}

function makeText(s: string): XNode {
    return { [TEXT_KEY]: s };
}

function getTextContent(wtEl: XNode): string {
    // A w:t node has only a single text child (or nothing).
    const kids = elChildren(wtEl);
    let out = "";
    for (const k of kids) {
        if (isTextNode(k)) out += String(k[TEXT_KEY] ?? "");
    }
    return out;
}

// Build a w:r element that wraps a piece of text. Newlines in the text are
// emitted as <w:br/> soft line breaks (interleaved with w:t/w:delText
// segments) so models can request multi-line replacements without the
// literal "\n" showing up as visible text.
function buildRun(rPr: XNode | null, text: string, tagName: "w:t" | "w:delText"): XNode {
    const children: XNode[] = [];
    if (rPr) children.push(cloneNode(rPr));
    const segments = text.split("\n");
    for (let i = 0; i < segments.length; i++) {
        if (i > 0) children.push(makeEl("w:br", []));
        const seg = segments[i];
        if (seg.length > 0) {
            children.push(
                makeEl(tagName, [makeText(seg)], { "xml:space": "preserve" }),
            );
        }
    }
    return makeEl("w:r", children);
}

function cloneNode<T>(n: T): T {
    return JSON.parse(JSON.stringify(n)) as T;
}

// ---------------------------------------------------------------------------
// Paragraph flattening
// ---------------------------------------------------------------------------

interface RunSlot {
    childIndex: number;         // index in paragraph.children
    rPr: XNode | null;          // reference (not cloned)
    /**
     * Per-w:t info. Slots preserve the relative order of the run's textual
     * children. Non-textual run children (w:tab, w:br, ...) are ignored for
     * the char stream but left in place via their surrounding w:r.
     */
    textNodes: { wtEl: XNode; text: string; paraStart: number; paraEnd: number }[];
}

interface Flattened {
    paraText: string;
    runs: RunSlot[];          // order corresponds to their paragraph position
    /** Built on first use by charMaps(); only edited paragraphs need it. */
    maps?: CharMaps;
}

/** For each char index in paraText: which run slot and which of its w:t nodes. */
interface CharMaps {
    charRun: Int32Array;      // runIdx
    charTextNode: Int32Array; // index into slot.textNodes
}

/**
 * Flatten a paragraph to its accepted-view text and run slots. Each w:t
 * records its [paraStart, paraEnd) span, which is all the per-character maps
 * are derived from, so those are built lazily by charMaps() for the few
 * paragraphs an edit actually rewrites — not for every paragraph read.
 */
function flattenParagraph(paraChildren: XNode[]): Flattened {
    const runs: RunSlot[] = [];
    let paraText = "";

    const processRun = (rEl: XNode, topChildIdx: number) => {
        const rKids = elChildren(rEl);
        let rPr: XNode | null = null;
        const textNodes: RunSlot["textNodes"] = [];
        for (const rk of rKids) {
            const name = elName(rk);
            if (name === "w:rPr") {
                rPr = rk;
            } else if (name === "w:t") {
                const txt = getTextContent(rk);
                const start = paraText.length;
                textNodes.push({
                    wtEl: rk,
                    text: txt,
                    paraStart: start,
                    paraEnd: start + txt.length,
                });
                paraText += txt;
            }
            // other run children (w:tab, w:br, w:sym, …) are left alone
        }
        runs.push({ childIndex: topChildIdx, rPr, textNodes });
    };

    for (let ci = 0; ci < paraChildren.length; ci++) {
        const child = paraChildren[ci];
        const name = elName(child);
        if (name === "w:r") {
            processRun(child, ci);
        } else if (name === "w:ins") {
            // Accepted view: include inner runs as if bare. childIndex points
            // at the w:ins wrapper so reconstruction can drop the wrapper
            // whole when a new edit touches any of these runs.
            for (const inner of elChildren(child)) {
                if (elName(inner) === "w:r") processRun(inner, ci);
            }
        }
        // w:del: skip entirely — accepted view excludes deleted text.
    }

    return { paraText, runs };
}

/** Per-character maps for a paragraph, filled span-by-span into typed arrays. */
function charMaps(flat: Flattened): CharMaps {
    if (flat.maps) return flat.maps;
    const charRun = new Int32Array(flat.paraText.length);
    const charTextNode = new Int32Array(flat.paraText.length);
    flat.runs.forEach((slot, runIdx) => {
        slot.textNodes.forEach((tn, tnIdx) => {
            charRun.fill(runIdx, tn.paraStart, tn.paraEnd);
            charTextNode.fill(tnIdx, tn.paraStart, tn.paraEnd);
        });
    });
    flat.maps = { charRun, charTextNode };
    return flat.maps;
}

// ---------------------------------------------------------------------------
// Planning edits on a paragraph
// ---------------------------------------------------------------------------

/**
 * A single logical change. Spans a contiguous [start, end) character range in
 * the paragraph text (may be empty for a pure insert) and may carry an
 * inserted string appended at `start`.
 */
interface PlannedChange {
    editIndex: number;            // source edit index
    deleteStart: number;          // paragraph text offset (inclusive)
    deleteEnd: number;            // paragraph text offset (exclusive); may equal start
    deletedText: string;          // substring of paraText in [start, end)
    insertedText: string;         // may be empty
    contextBefore: string;
    contextAfter: string;
    reason?: string;
    changeId: string;             // logical id (not the w:id)
    delWId?: string;              // w:id of w:del wrapper (if deletedText non-empty)
    insWId?: string;              // w:id of w:ins wrapper (if insertedText non-empty)
}

/**
 * Collapse a find/replace pair into a minimal `{deletedText, insertedText}`
 * tuple anchored at a single start position. A character-level diff would
 * produce sequences like EQ-DEL-EQ-INS; for the tracked-change UI we want one
 * "replace this substring with that substring" card per edit, so only the
 * common prefix and suffix are trimmed and the rest is one span.
 */
function collapseDiff(find: string, replace: string): { deleted: string; inserted: string; leadingEq: number; trailingEq: number } {
    // Find leading/trailing common substrings so the tracked range is minimal
    let leading = 0;
    const minLen = Math.min(find.length, replace.length);
    while (leading < minLen && find[leading] === replace[leading]) leading++;
    let trailing = 0;
    while (
        trailing < minLen - leading &&
        find[find.length - 1 - trailing] === replace[replace.length - 1 - trailing]
    ) {
        trailing++;
    }
    const deleted = find.slice(leading, find.length - trailing);
    const inserted = replace.slice(leading, replace.length - trailing);
    return { deleted, inserted, leadingEq: leading, trailingEq: trailing };
}

// ---------------------------------------------------------------------------
// Paragraph reconstruction
// ---------------------------------------------------------------------------

/**
 * Given a paragraph's children and a sorted, non-overlapping list of
 * `PlannedChange`s that fall within it, return a new children array with
 * tracked changes inserted.
 */
function reconstructParagraph(
    paraChildren: XNode[],
    flat: Flattened,
    plan: PlannedChange[],
    now: string,
    author: string,
): XNode[] {
    if (plan.length === 0) return paraChildren;
    const { charRun, charTextNode } = charMaps(flat);

    // Determine the run-index span that edits touch.
    let firstRunIdx = flat.runs.length;
    let lastRunIdx = -1;
    for (const p of plan) {
        for (let pos = p.deleteStart; pos < p.deleteEnd; pos++) {
            const r = charRun[pos];
            if (r < firstRunIdx) firstRunIdx = r;
            if (r > lastRunIdx) lastRunIdx = r;
        }
        // Also include the run to the left/right of a pure insertion so we
        // can inherit its rPr.
        if (p.deleteStart === p.deleteEnd && p.deleteStart < flat.paraText.length) {
            const r = charRun[p.deleteStart];
            if (r < firstRunIdx) firstRunIdx = r;
            if (r > lastRunIdx) lastRunIdx = r;
        } else if (p.deleteStart === p.deleteEnd && p.deleteStart > 0) {
            const r = charRun[p.deleteStart - 1];
            if (r < firstRunIdx) firstRunIdx = r;
            if (r > lastRunIdx) lastRunIdx = r;
        }
    }
    if (firstRunIdx > lastRunIdx) {
        // No runs touched (edits against empty paragraph?) — nothing to do.
        return paraChildren;
    }

    // Child-index range in paragraph.children we are going to replace.
    const startChildIdx = flat.runs[firstRunIdx].childIndex;
    const endChildIdx = flat.runs[lastRunIdx].childIndex;

    // Paragraph-text range that this run span covers.
    const firstRun = flat.runs[firstRunIdx];
    const lastRun = flat.runs[lastRunIdx];
    const spanStart =
        firstRun.textNodes.length > 0 ? firstRun.textNodes[0].paraStart : 0;
    const spanEnd =
        lastRun.textNodes.length > 0
            ? lastRun.textNodes[lastRun.textNodes.length - 1].paraEnd
            : spanStart;

    // Walk [spanStart, spanEnd) in paraText, producing a new children array.
    const newRunGroup: XNode[] = [];

    // Helper: get the rPr for the run containing paragraph offset `pos`
    // (clamped to the touched span). Used to inherit formatting for
    // insertions that fall exactly on a boundary.
    const rPrForPos = (pos: number): XNode | null => {
        if (pos < 0) pos = 0;
        if (pos >= flat.paraText.length) pos = flat.paraText.length - 1;
        if (pos < 0) return firstRun.rPr;
        return flat.runs[charRun[pos]].rPr;
    };

    // Emit a "normal" run fragment covering [a, b) of paraText, grouping
    // consecutive chars that belong to the same source text node.
    const emitNormal = (a: number, b: number) => {
        if (a >= b) return;
        let i = a;
        while (i < b) {
            const runIdx = charRun[i];
            const tnIdx = charTextNode[i];
            let j = i + 1;
            while (
                j < b &&
                charRun[j] === runIdx &&
                charTextNode[j] === tnIdx
            ) {
                j++;
            }
            const slot = flat.runs[runIdx];
            const rPr = slot.rPr;
            const slice = flat.paraText.slice(i, j);
            newRunGroup.push(buildRun(rPr, slice, "w:t"));
            i = j;
        }
    };

    // Emit a w:del wrapping run fragments covering [a, b) of paraText.
    const emitDel = (a: number, b: number, wId: string) => {
        if (a >= b) return;
        const inner: XNode[] = [];
        let i = a;
        while (i < b) {
            const runIdx = charRun[i];
            const tnIdx = charTextNode[i];
            let j = i + 1;
            while (
                j < b &&
                charRun[j] === runIdx &&
                charTextNode[j] === tnIdx
            ) {
                j++;
            }
            const slot = flat.runs[runIdx];
            const slice = flat.paraText.slice(i, j);
            inner.push(buildRun(slot.rPr, slice, "w:delText"));
            i = j;
        }
        newRunGroup.push(
            makeEl("w:del", inner, {
                "w:id": wId,
                "w:author": author,
                "w:date": now,
            }),
        );
    };

    // Emit a w:ins at position `pos` inheriting rPr from there.
    const emitIns = (pos: number, text: string, wId: string) => {
        if (!text) return;
        const rPr = rPrForPos(pos === spanEnd ? pos - 1 : pos);
        const run = buildRun(rPr, text, "w:t");
        newRunGroup.push(
            makeEl("w:ins", [run], {
                "w:id": wId,
                "w:author": author,
                "w:date": now,
            }),
        );
    };

    let cursor = spanStart;
    for (const p of plan) {
        // Untouched slice before this edit
        emitNormal(cursor, p.deleteStart);
        // Insertion fires at the edit boundary
        if (p.insertedText) emitIns(p.deleteStart, p.insertedText, p.insWId!);
        // Deletion wraps the span
        if (p.deleteEnd > p.deleteStart)
            emitDel(p.deleteStart, p.deleteEnd, p.delWId!);
        cursor = p.deleteEnd;
    }
    emitNormal(cursor, spanEnd);

    // Replace only the w:r children that the edits touch; preserve any other
    // interleaved elements (bookmarks, existing tracked-changes, w:sdt …) at
    // their original positions.
    const droppedChildIdx = new Set<number>();
    for (let r = firstRunIdx; r <= lastRunIdx; r++) {
        droppedChildIdx.add(flat.runs[r].childIndex);
    }
    // Any w:del wrappers that sit inside the span we're rewriting are also
    // dropped, which accepts their deletions (their text is already absent
    // from paraText in the accepted view).
    for (let i = startChildIdx; i <= endChildIdx; i++) {
        if (elName(paraChildren[i]) === "w:del") droppedChildIdx.add(i);
    }
    const firstDroppedIdx = startChildIdx;
    void endChildIdx;
    const out: XNode[] = [];
    for (let i = 0; i < paraChildren.length; i++) {
        if (i === firstDroppedIdx) {
            for (const n of newRunGroup) out.push(n);
        }
        if (droppedChildIdx.has(i)) continue;
        out.push(paraChildren[i]);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Locating context in the document
// ---------------------------------------------------------------------------

interface ParagraphRef {
    paraNode: XNode;
    paraChildren: XNode[];
    flat: Flattened;
    globalStart: number; // where this paragraph starts in the full doc text
}

// --- Whitespace / punctuation normalization for anchor matching -------------
// The text LLMs see (via mammoth's extractRawText) does not line up 1:1 with
// the raw w:t concatenation: smart quotes, non-breaking spaces, tabs, and
// runs of whitespace all differ. We normalize both haystack and needle to
// a canonical form for matching, then map matched offsets back to the
// original paragraph text.

function preNormalize(s: string): string {
    // All 1-to-1 character replacements — preserves length for straightforward
    // index mapping.
    return s
        .replace(/[\u2018\u2019\u2032]/g, "'")
        .replace(/[\u201C\u201D\u2033]/g, '"')
        .replace(/[\u2013\u2014]/g, "-")
        .replace(/\u00A0/g, " ")
        .replace(/\u200B/g, " ");
}

interface Normalized {
    norm: string;
    // origIdx[i] = index in the *original* string for norm[i]
    origIdx: number[];
}

function normalizeWs(input: string): Normalized {
    const s = preNormalize(input);
    const norm: string[] = [];
    const origIdx: number[] = [];
    let prevSpace = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (/\s/.test(ch)) {
            if (!prevSpace) {
                norm.push(" ");
                origIdx.push(i);
                prevSpace = true;
            }
        } else {
            norm.push(ch);
            origIdx.push(i);
            prevSpace = false;
        }
    }
    return { norm: norm.join(""), origIdx };
}

/**
 * Locate the unique position in `hayNorm` where `findNorm` appears AND is
 * preceded by `ctxBeforeNorm` AND followed by `ctxAfterNorm`. The context
 * check compares in place (`startsWith` at an offset) rather than against a
 * concatenation, so boundary-whitespace collapsing doesn't matter, and never
 * copies a substring. Returns the normalized [start, end) range of the
 * `find` portion, or a structured error.
 *
 * Candidates always come from `indexOf` on a non-empty needle: `findNorm`
 * itself, or — for a pure insertion, where `findNorm` is empty — whichever
 * context side is present. Scanning stops at the second candidate because
 * the verdict is already "ambiguous".
 */
function findUniqueAnchor(
    hayNorm: string,
    findNorm: string,
    ctxBeforeNorm: string,
    ctxAfterNorm: string,
): { start: number; end: number } | { error: "none" | "ambiguous" } {
    const checkCtx = (pos: number): boolean => {
        if (ctxBeforeNorm) {
            const start = pos - ctxBeforeNorm.length;
            if (start < 0 || !hayNorm.startsWith(ctxBeforeNorm, start))
                return false;
        }
        if (ctxAfterNorm && !hayNorm.startsWith(ctxAfterNorm, pos + findNorm.length))
            return false;
        return true;
    };

    // The needle that drives the scan and how far a hit at `idx` sits from
    // the anchor position it implies.
    let needle = findNorm;
    let shift = 0;
    if (!needle) {
        if (ctxBeforeNorm) {
            needle = ctxBeforeNorm;
            shift = ctxBeforeNorm.length;
        } else if (ctxAfterNorm) {
            needle = ctxAfterNorm;
        } else {
            // Empty find, no context: every one of the hay.length + 1
            // positions matches, so only an empty paragraph is unique.
            return hayNorm.length === 0
                ? { start: 0, end: 0 }
                : { error: "ambiguous" };
        }
    }

    let found = -1;
    for (let from = 0; ; ) {
        const idx = hayNorm.indexOf(needle, from);
        if (idx < 0) break;
        const pos = idx + shift;
        if (checkCtx(pos)) {
            if (found >= 0) return { error: "ambiguous" };
            found = pos;
        }
        from = idx + 1;
    }

    if (found < 0) return { error: "none" };
    return { start: found, end: found + findNorm.length };
}

/** Map a normalized [start, end) range back to the original string range. */
function mapNormRangeToOriginal(
    paraNorm: Normalized,
    origLen: number,
    normStart: number,
    normEnd: number,
): { start: number; end: number } {
    const origStart =
        normStart < paraNorm.origIdx.length
            ? paraNorm.origIdx[normStart]
            : origLen;
    const origEnd =
        normEnd === normStart
            ? origStart
            : normEnd - 1 < paraNorm.origIdx.length
              ? paraNorm.origIdx[normEnd - 1] + 1
              : origLen;
    return { start: origStart, end: origEnd };
}

// ---------------------------------------------------------------------------
// Main: applyTrackedEdits
// ---------------------------------------------------------------------------

function createParser() {
    return new XMLParser({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        preserveOrder: true,
        trimValues: false,
        parseTagValue: false,
        parseAttributeValue: false,
        processEntities: true,
    });
}

function createBuilder() {
    return new XMLBuilder({
        ignoreAttributes: false,
        attributeNamePrefix: "@_",
        preserveOrder: true,
        suppressEmptyNode: false,
        processEntities: true,
    });
}

function findBody(doc: XNode[]): XNode[] | null {
    for (const top of doc) {
        if (elName(top) === "w:document") {
            for (const c of elChildren(top)) {
                if (elName(c) === "w:body") return elChildren(c);
            }
        }
    }
    return null;
}

/** Tracked property changes, whose w:id shares the numbering of w:ins/w:del. */
const TRACKED_PROPERTY_CHANGES = new Set([
    "w:pPrChange",
    "w:rPrChange",
    "w:sectPrChange",
    "w:tblPrChange",
    "w:trPrChange",
    "w:tcPrChange",
    "w:numberingChange",
]);

/**
 * Walk a tree and collect all max w:id values in w:ins/w:del so new changes
 * can start their numbering safely above it.
 */
function maxTrackedId(doc: XNode[]): number {
    let max = 0;
    const visit = (n: unknown) => {
        const name = elName(n);
        if (!name) return;
        if (name === "w:ins" || name === "w:del" || TRACKED_PROPERTY_CHANGES.has(name)) {
            const a = elAttrs(n);
            const raw = a["@_w:id"];
            if (raw != null) {
                const v = parseInt(String(raw), 10);
                if (Number.isFinite(v) && v > max) max = v;
            }
        }
        for (const c of elChildren(n as XNode)) visit(c);
    };
    for (const top of doc) visit(top);
    return max;
}

/**
 * Extract the body text of a .docx using the same flattening rules as the
 * tracked-changes matcher. Paragraphs are joined by a single newline. The
 * output is what the LLM should base its `find` / `context_before` /
 * `context_after` strings on, since it exactly mirrors the string the
 * anchor matcher operates against.
 */
export async function extractDocxBodyText(bytes: Buffer): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    const docXmlFile = getZipEntry(zip, "word/document.xml");
    if (!docXmlFile) return "";
    const docXmlRaw = await docXmlFile.async("string");
    const parser = createParser();
    const tree = parser.parse(docXmlRaw) as XNode[];
    const bodyChildren = findBody(tree);
    if (!bodyChildren) return "";

    const lines: string[] = [];
    const collect = (nodes: XNode[]) => {
        for (const n of nodes) {
            const name = elName(n);
            if (!name) continue;
            if (name === "w:p") {
                const flat = flattenParagraph(elChildren(n));
                lines.push(flat.paraText);
            } else if (
                name === "w:tbl" ||
                name === "w:tr" ||
                name === "w:tc" ||
                name === "w:sdt" ||
                name === "w:sdtContent"
            ) {
                collect(elChildren(n));
            }
        }
    };
    collect(bodyChildren);
    return lines.join("\n");
}

/**
 * Walk document.xml in document order and collect the w:id for every
 * w:ins / w:del wrapper. No production caller remains; the tests use it to
 * check which tracked changes applyTrackedEdits and resolveTrackedChange
 * leave behind.
 */
export async function extractTrackedChangeIds(
    bytes: Buffer,
): Promise<{ kind: "ins" | "del"; w_id: string }[]> {
    const zip = await JSZip.loadAsync(bytes);
    const docXmlFile = getZipEntry(zip, "word/document.xml");
    if (!docXmlFile) return [];
    const docXmlRaw = await docXmlFile.async("string");
    const parser = createParser();
    const tree = parser.parse(docXmlRaw) as XNode[];
    const out: { kind: "ins" | "del"; w_id: string }[] = [];
    const visit = (n: unknown) => {
        const name = elName(n);
        if (!name) return;
        if (name === "w:ins" || name === "w:del") {
            const a = elAttrs(n);
            const raw = a["@_w:id"];
            if (raw != null) {
                out.push({
                    kind: name === "w:ins" ? "ins" : "del",
                    w_id: String(raw),
                });
            }
        }
        for (const c of elChildren(n as XNode)) visit(c);
    };
    for (const top of tree) visit(top);
    return out;
}

export async function applyTrackedEdits(
    bytes: Buffer,
    edits: EditInput[],
    opts?: { author?: string },
): Promise<ApplyTrackedEditsResult> {
    const author = opts?.author ?? "Mike";
    const now = new Date().toISOString();

    const zip = await JSZip.loadAsync(bytes);
    const docXmlFile = getZipEntry(zip, "word/document.xml");
    if (!docXmlFile) throw new Error("document.xml missing from docx");
    const docXmlRaw = await docXmlFile.async("string");

    const parser = createParser();
    const tree = parser.parse(docXmlRaw) as XNode[];

    const bodyChildren = findBody(tree);
    if (!bodyChildren) throw new Error("w:body missing from document.xml");

    // Build paragraph table (only w:p at the top level of the body — does not
    // recurse into tables; for tables, w:p also appears inside w:tbl > w:tr >
    // w:tc so we need to traverse deeper).
    const paragraphs: ParagraphRef[] = [];
    const collectParagraphs = (nodes: XNode[]) => {
        for (const n of nodes) {
            const name = elName(n);
            if (!name) continue;
            if (name === "w:p") {
                const kids = elChildren(n);
                const flat = flattenParagraph(kids);
                paragraphs.push({
                    paraNode: n,
                    paraChildren: kids,
                    flat,
                    globalStart: 0, // set below
                });
            } else if (name === "w:tbl" || name === "w:tr" || name === "w:tc" || name === "w:sdt" || name === "w:sdtContent") {
                collectParagraphs(elChildren(n));
            }
        }
    };
    collectParagraphs(bodyChildren);

    // Assign global offsets (paragraphs joined by "\n" so context can
    // straddle a paragraph boundary, though edits themselves must stay
    // inside a single paragraph).
    {
        let off = 0;
        for (const p of paragraphs) {
            p.globalStart = off;
            off += p.flat.paraText.length + 1; // +1 for synthetic separator
        }
    }

    // Precompute normalized forms per paragraph for reuse across edits.
    const paraNorms: Normalized[] = paragraphs.map((p) =>
        normalizeWs(p.flat.paraText),
    );

    let nextWId = maxTrackedId(tree) + 1;
    const plansPerParagraph = new Map<number, PlannedChange[]>();
    const appliedChanges: AppliedChange[] = [];
    const errors: EditError[] = [];

    for (let editIdx = 0; editIdx < edits.length; editIdx++) {
        const edit = edits[editIdx];
        const find = edit.find ?? "";
        const replace = edit.replace ?? "";
        const ctxBefore = edit.context_before ?? "";
        const ctxAfter = edit.context_after ?? "";

        if (!find && !replace) {
            errors.push({ index: editIdx, reason: "Empty edit." });
            continue;
        }
        if (!find && !ctxBefore && !ctxAfter) {
            errors.push({
                index: editIdx,
                reason: "Pure insertion requires context_before or context_after.",
            });
            continue;
        }

        const findNorm = normalizeWs(find).norm;
        const ctxBeforeNorm = normalizeWs(ctxBefore).norm;
        const ctxAfterNorm = normalizeWs(ctxAfter).norm;

        // Strategy:
        //   1) find + full context  (strictest — preferred)
        //   2) find + half context  (drop whichever context side is shorter)
        //   3) find alone           (only if globally unique across doc)
        // At each stage we scan every paragraph. "Unique across the doc"
        // means exactly one paragraph yields exactly one match.
        type Hit = { paraIdx: number; normStart: number; normEnd: number };

        /**
         * Search every paragraph with the given context sides. If any
         * paragraph returns a match AND no paragraph is internally ambiguous,
         * return the collected hits; otherwise signal ambiguous.
         */
        const tryStrategy = (
            cb: string,
            ca: string,
        ): { kind: "ok"; hits: Hit[] } | { kind: "ambiguous" } => {
            const hits: Hit[] = [];
            let ambiguous = false;
            for (let pi = 0; pi < paragraphs.length; pi++) {
                const r = findUniqueAnchor(
                    paraNorms[pi].norm,
                    findNorm,
                    cb,
                    ca,
                );
                if ("error" in r) {
                    if (r.error === "ambiguous") ambiguous = true;
                    continue;
                }
                hits.push({ paraIdx: pi, normStart: r.start, normEnd: r.end });
            }
            if (ambiguous || hits.length > 1) return { kind: "ambiguous" };
            return { kind: "ok", hits };
        };

        let selected: Hit | null = null;
        const attempts = [
            { cb: ctxBeforeNorm, ca: ctxAfterNorm },
            { cb: ctxBeforeNorm, ca: "" },
            { cb: "", ca: ctxAfterNorm },
            { cb: "", ca: "" }, // find-only
        ];
        let sawAmbiguous = false;
        for (const { cb, ca } of attempts) {
            const r = tryStrategy(cb, ca);
            if (r.kind === "ambiguous") {
                sawAmbiguous = true;
                continue;
            }
            if (r.hits.length === 1) {
                selected = r.hits[0];
                break;
            }
        }

        if (!selected) {
            errors.push({
                index: editIdx,
                reason: sawAmbiguous
                    ? `Ambiguous match for find="${truncate(find, 80)}". Add longer context_before / context_after so the anchor is unique.`
                    : `Could not locate find="${truncate(find, 80)}" in the document. Re-read the document and copy context verbatim (including punctuation & whitespace).`,
            });
            continue;
        }

        const hit = selected;
        const paraIdx = hit.paraIdx;
        const paraNorm = paraNorms[paraIdx];
        const origLen = paragraphs[paraIdx].flat.paraText.length;
        const { start: findStart, end: findEnd } = mapNormRangeToOriginal(
            paraNorm,
            origLen,
            hit.normStart,
            hit.normEnd,
        );

        // Use the actual original text in that range as `deletedText` —
        // this preserves the document's whitespace/quote style rather than
        // the normalized needle the LLM provided.
        const originalFind = paragraphs[paraIdx].flat.paraText.slice(
            findStart,
            findEnd,
        );

        const { deleted, inserted, leadingEq } = collapseDiff(
            originalFind,
            replace,
        );
        const minStart = findStart + leadingEq;
        const minEnd = minStart + deleted.length;
        void findEnd;

        const changeId = `mike-${editIdx}-${Date.now()}`;
        const plan: PlannedChange = {
            editIndex: editIdx,
            deleteStart: minStart,
            deleteEnd: minEnd,
            deletedText: deleted,
            insertedText: inserted,
            contextBefore: edit.context_before ?? "",
            contextAfter: edit.context_after ?? "",
            reason: edit.reason,
            changeId,
            delWId: deleted ? String(nextWId++) : undefined,
            insWId: inserted ? String(nextWId++) : undefined,
        };

        // Check for overlap with earlier plans in the same paragraph.
        const existing = plansPerParagraph.get(paraIdx) ?? [];
        const overlap = existing.some(
            (p) => !(plan.deleteEnd <= p.deleteStart || plan.deleteStart >= p.deleteEnd),
        );
        if (overlap) {
            errors.push({
                index: editIdx,
                reason: "Overlaps a previous edit in the same paragraph.",
            });
            continue;
        }

        existing.push(plan);
        existing.sort((a, b) => a.deleteStart - b.deleteStart);
        plansPerParagraph.set(paraIdx, existing);

        appliedChanges.push({
            id: changeId,
            delId: plan.delWId,
            insId: plan.insWId,
            deletedText: plan.deletedText,
            insertedText: plan.insertedText,
            contextBefore: plan.contextBefore,
            contextAfter: plan.contextAfter,
            reason: plan.reason,
        });
    }

    // Apply plans per paragraph.
    for (const [paraIdx, plan] of plansPerParagraph) {
        const p = paragraphs[paraIdx];
        const newKids = reconstructParagraph(
            p.paraChildren,
            p.flat,
            plan,
            now,
            author,
        );
        setChildren(p.paraNode, newKids);
    }

    const builder = createBuilder();
    const rebuiltXml = builder.build(tree);
    const withDecl = ensureXmlDeclaration(rebuiltXml);
    setZipEntry(zip, "word/document.xml", withDecl);

    const outBuf = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
    });
    return { bytes: outBuf, changes: appliedChanges, errors };
}

// ---------------------------------------------------------------------------
// Paragraph alignment as a tracked formatting change
// ---------------------------------------------------------------------------

export type ParagraphAlignment = "justify" | "left" | "center" | "right";

const JC_VALUE: Record<ParagraphAlignment, string> = {
    justify: "both",
    left: "left",
    center: "center",
    right: "right",
};

/** What a w:jc value means, with the bidi-neutral names folded in. */
function alignmentOf(jc: string | null): ParagraphAlignment | null {
    switch (jc) {
        case null:
            return null;
        case "both":
        case "distribute":
        case "thaiDistribute":
        case "lowKashida":
        case "mediumKashida":
        case "highKashida":
            return "justify";
        case "center":
            return "center";
        case "right":
        case "end":
            return "right";
        default:
            return "left";
    }
}

export interface AlignParagraphsInput {
    alignment: ParagraphAlignment;
    /**
     * "body": every paragraph with text outside tables that is not centered
     * or right-aligned now (titles, headings set apart, signature lines stay).
     * Otherwise the paragraphs whose text starts with one of these strings.
     */
    paragraphs: "body" | string[];
    reason?: string;
}

export interface AlignParagraphsResult {
    bytes: Buffer;
    /** One change for the whole request; insId lists every w:id, comma-separated. */
    change: AppliedChange | null;
    paragraphCount: number;
    /** Requested paragraph starts that matched no paragraph, or several. */
    unmatched: string[];
}

function childNamed(n: XNode, name: string): XNode | undefined {
    return elChildren(n).find((k) => elName(k) === name);
}

function jcOf(pPr: XNode | undefined): string | null {
    if (!pPr) return null;
    const jc = childNamed(pPr, "w:jc");
    if (!jc) return null;
    const v = elAttrs(jc)["@_w:val"];
    return v == null ? null : String(v);
}

/** Paragraph style id → its w:jc, following basedOn; plus the default. */
async function styleAlignments(zip: JSZip): Promise<{
    byStyle: (styleId: string | null) => string | null;
}> {
    const file = getZipEntry(zip, "word/styles.xml");
    const styles = new Map<string, { jc: string | null; basedOn: string | null }>();
    let defaultStyle: string | null = null;
    let docDefault: string | null = null;
    if (file) {
        const tree = createParser().parse(await file.async("string")) as XNode[];
        for (const top of tree) {
            if (elName(top) !== "w:styles") continue;
            for (const el of elChildren(top)) {
                const name = elName(el);
                if (name === "w:docDefaults") {
                    const pPrDefault = childNamed(el, "w:pPrDefault");
                    const pPr = pPrDefault ? childNamed(pPrDefault, "w:pPr") : undefined;
                    docDefault = jcOf(pPr);
                }
                if (name !== "w:style") continue;
                const a = elAttrs(el);
                if (a["@_w:type"] !== "paragraph") continue;
                const id = String(a["@_w:styleId"] ?? "");
                const basedOn = childNamed(el, "w:basedOn");
                styles.set(id, {
                    jc: jcOf(childNamed(el, "w:pPr")),
                    basedOn: basedOn ? String(elAttrs(basedOn)["@_w:val"] ?? "") || null : null,
                });
                if (a["@_w:default"] === "1" || a["@_w:default"] === "true") defaultStyle = id;
            }
        }
    }
    const byStyle = (styleId: string | null): string | null => {
        let id = styleId ?? defaultStyle;
        const seen = new Set<string>();
        while (id && !seen.has(id)) {
            seen.add(id);
            const style = styles.get(id);
            if (!style) break;
            if (style.jc) return style.jc;
            id = style.basedOn;
        }
        return docDefault;
    };
    return { byStyle };
}

/** Where w:jc goes in w:pPr: before every element the schema puts after it. */
const AFTER_JC = new Set([
    "w:textDirection",
    "w:textAlignment",
    "w:textboxTightWrap",
    "w:outlineLvl",
    "w:divId",
    "w:cnfStyle",
    "w:rPr",
    "w:sectPr",
    "w:pPrChange",
]);

/**
 * Set the alignment of paragraphs as tracked formatting changes
 * (w:pPrChange), so each can be accepted or rejected like a text edit.
 */
export async function applyParagraphAlignment(
    bytes: Buffer,
    input: AlignParagraphsInput,
    opts?: { author?: string },
): Promise<AlignParagraphsResult> {
    const author = opts?.author ?? "Mike";
    const now = new Date().toISOString();
    const target = JC_VALUE[input.alignment];

    const zip = await JSZip.loadAsync(bytes);
    const docXmlFile = getZipEntry(zip, "word/document.xml");
    if (!docXmlFile) throw new Error("document.xml missing from docx");
    const tree = createParser().parse(await docXmlFile.async("string")) as XNode[];
    const bodyChildren = findBody(tree);
    if (!bodyChildren) throw new Error("w:body missing from document.xml");
    const { byStyle } = await styleAlignments(zip);

    type Para = { node: XNode; text: string; inTable: boolean };
    const paragraphs: Para[] = [];
    const collect = (nodes: XNode[], inTable: boolean) => {
        for (const n of nodes) {
            const name = elName(n);
            if (name === "w:p") {
                paragraphs.push({
                    node: n,
                    text: flattenParagraph(elChildren(n)).paraText,
                    inTable,
                });
            } else if (name === "w:tbl") {
                collect(elChildren(n), true);
            } else if (name === "w:tr" || name === "w:tc" || name === "w:sdt" || name === "w:sdtContent") {
                collect(elChildren(n), inTable);
            }
        }
    };
    collect(bodyChildren, false);

    const effectiveJc = (p: XNode): string | null => {
        const pPr = childNamed(p, "w:pPr");
        const own = jcOf(pPr);
        if (own) return own;
        const style = pPr ? childNamed(pPr, "w:pStyle") : undefined;
        return byStyle(style ? String(elAttrs(style)["@_w:val"] ?? "") || null : null);
    };

    const chosen = new Set<Para>();
    const unmatched: string[] = [];
    if (input.paragraphs === "body") {
        for (const p of paragraphs) {
            if (p.inTable || !p.text.trim()) continue;
            const current = alignmentOf(effectiveJc(p.node));
            if (current === "center" || current === "right") continue;
            chosen.add(p);
        }
    } else {
        for (const start of input.paragraphs) {
            const needle = normalizeWs(start).norm.trim();
            const hits = needle
                ? paragraphs.filter((p) => normalizeWs(p.text).norm.trim().startsWith(needle))
                : [];
            if (hits.length !== 1) unmatched.push(start);
            else chosen.add(hits[0]);
        }
    }

    let nextWId = maxTrackedId(tree) + 1;
    const ids: string[] = [];
    for (const p of chosen) {
        if (alignmentOf(effectiveJc(p.node)) === input.alignment) continue;
        let pPr = childNamed(p.node, "w:pPr");
        if (!pPr) {
            pPr = makeEl("w:pPr", []);
            setChildren(p.node, [pPr, ...elChildren(p.node)]);
        }
        const kids = elChildren(pPr);
        const hasChange = kids.some((k) => elName(k) === "w:pPrChange");
        const recorded = kids
            .filter((k) => {
                const name = elName(k);
                return name !== "w:rPr" && name !== "w:sectPr" && name !== "w:pPrChange";
            })
            .map(cloneNode);
        const withoutJc = kids.filter((k) => elName(k) !== "w:jc");
        const at = withoutJc.findIndex((k) => AFTER_JC.has(elName(k) ?? ""));
        const jc = makeEl("w:jc", [], { "w:val": target });
        const next = at < 0
            ? [...withoutJc, jc]
            : [...withoutJc.slice(0, at), jc, ...withoutJc.slice(at)];
        // A paragraph already carrying a property change keeps it: it records
        // the properties before any of the tracked changes.
        if (!hasChange) {
            const id = String(nextWId++);
            ids.push(id);
            next.push(
                makeEl("w:pPrChange", [makeEl("w:pPr", recorded)], {
                    "w:id": id,
                    "w:author": author,
                    "w:date": now,
                }),
            );
        }
        setChildren(pPr, next);
    }

    if (!ids.length) {
        return { bytes, change: null, paragraphCount: 0, unmatched };
    }
    setZipEntry(zip, "word/document.xml", ensureXmlDeclaration(createBuilder().build(tree)));
    const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    return {
        bytes: out,
        change: {
            id: `mike-align-${Date.now()}`,
            insId: ids.join(","),
            deletedText: "",
            insertedText: "",
            contextBefore: "",
            contextAfter: "",
            reason: input.reason,
            format: { alignment: input.alignment, paragraphs: ids.length },
        },
        paragraphCount: ids.length,
        unmatched,
    };
}

// ---------------------------------------------------------------------------
// Font as a tracked formatting change
// ---------------------------------------------------------------------------

export interface SetFontInput {
    font: string;
    /** "all": every paragraph, tables included. Otherwise paragraph openings. */
    paragraphs: "all" | string[];
    reason?: string;
}

/** Where w:rFonts goes in w:rPr: right after w:rStyle. */
function withFont(kids: XNode[], font: string): XNode[] {
    const without = kids.filter((k) => elName(k) !== "w:rFonts");
    const rFonts = makeEl("w:rFonts", [], {
        "w:ascii": font,
        "w:hAnsi": font,
        "w:eastAsia": font,
        "w:cs": font,
    });
    const at = without[0] && elName(without[0]) === "w:rStyle" ? 1 : 0;
    return [...without.slice(0, at), rFonts, ...without.slice(at)];
}

function fontOf(rPr: XNode | undefined): string | null {
    const rFonts = rPr ? childNamed(rPr, "w:rFonts") : undefined;
    if (!rFonts) return null;
    const a = elAttrs(rFonts);
    if (a["@_w:asciiTheme"] || a["@_w:hAnsiTheme"]) return null;
    return a["@_w:ascii"] ?? a["@_w:hAnsi"] ?? null;
}

/**
 * Set the font of paragraphs' runs, and of their paragraph marks (which list
 * numbers take), as tracked formatting changes (w:rPrChange).
 */
export async function applyRunFont(
    bytes: Buffer,
    input: SetFontInput,
    opts?: { author?: string },
): Promise<AlignParagraphsResult> {
    const author = opts?.author ?? "Mike";
    const now = new Date().toISOString();
    const font = input.font.trim();

    const zip = await JSZip.loadAsync(bytes);
    const docXmlFile = getZipEntry(zip, "word/document.xml");
    if (!docXmlFile) throw new Error("document.xml missing from docx");
    const tree = createParser().parse(await docXmlFile.async("string")) as XNode[];
    const bodyChildren = findBody(tree);
    if (!bodyChildren) throw new Error("w:body missing from document.xml");

    const paragraphs: { node: XNode; text: string }[] = [];
    const collect = (nodes: XNode[]) => {
        for (const n of nodes) {
            const name = elName(n);
            if (name === "w:p") {
                paragraphs.push({ node: n, text: flattenParagraph(elChildren(n)).paraText });
            } else if (name === "w:tbl" || name === "w:tr" || name === "w:tc" || name === "w:sdt" || name === "w:sdtContent") {
                collect(elChildren(n));
            }
        }
    };
    collect(bodyChildren);

    const unmatched: string[] = [];
    let chosen: XNode[];
    if (input.paragraphs === "all") {
        chosen = paragraphs.map((p) => p.node);
    } else {
        chosen = [];
        for (const start of input.paragraphs) {
            const needle = normalizeWs(start).norm.trim();
            const hits = needle
                ? paragraphs.filter((p) => normalizeWs(p.text).norm.trim().startsWith(needle))
                : [];
            if (hits.length !== 1) unmatched.push(start);
            else chosen.push(hits[0].node);
        }
    }

    let nextWId = maxTrackedId(tree) + 1;
    const ids: string[] = [];
    let paragraphCount = 0;

    /** Give one run (or paragraph mark) the font; returns whether it changed. */
    const setOn = (owner: XNode): boolean => {
        let rPr = childNamed(owner, "w:rPr");
        if (fontOf(rPr) === font) return false;
        if (!rPr) {
            rPr = makeEl("w:rPr", []);
            const kids = elChildren(owner);
            // A paragraph mark's w:rPr follows the other paragraph properties,
            // before a section break or a property change.
            if (elName(owner) === "w:pPr") {
                const at = kids.findIndex((k) => {
                    const name = elName(k);
                    return name === "w:sectPr" || name === "w:pPrChange";
                });
                setChildren(owner, at < 0 ? [...kids, rPr] : [...kids.slice(0, at), rPr, ...kids.slice(at)]);
            } else {
                setChildren(owner, [rPr, ...kids]);
            }
        }
        const kids = elChildren(rPr);
        const existing = kids.find((k) => elName(k) === "w:rPrChange");
        const plain = kids.filter((k) => elName(k) !== "w:rPrChange");
        const next = withFont(plain, font);
        // A run already carrying a property change keeps it: it records the
        // properties before any of the tracked changes.
        if (existing) {
            next.push(existing);
        } else {
            const id = String(nextWId++);
            ids.push(id);
            next.push(
                makeEl("w:rPrChange", [makeEl("w:rPr", plain.map(cloneNode))], {
                    "w:id": id,
                    "w:author": author,
                    "w:date": now,
                }),
            );
        }
        setChildren(rPr, next);
        return true;
    };

    const runsIn = (nodes: XNode[], out: XNode[]) => {
        for (const n of nodes) {
            const name = elName(n);
            if (name === "w:r") out.push(n);
            else if (name && name !== "w:pPr") runsIn(elChildren(n), out);
        }
        return out;
    };

    for (const p of chosen) {
        let changed = false;
        for (const run of runsIn(elChildren(p), [])) {
            const hasText = elChildren(run).some((k) => {
                const name = elName(k);
                return name === "w:t" || name === "w:delText" || name === "w:tab";
            });
            if (hasText && setOn(run)) changed = true;
        }
        let pPr = childNamed(p, "w:pPr");
        if (!pPr) {
            pPr = makeEl("w:pPr", []);
            setChildren(p, [pPr, ...elChildren(p)]);
        }
        if (setOn(pPr)) changed = true;
        if (changed) paragraphCount++;
    }

    if (!ids.length) {
        return { bytes, change: null, paragraphCount: 0, unmatched };
    }
    setZipEntry(zip, "word/document.xml", ensureXmlDeclaration(createBuilder().build(tree)));
    const out = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    return {
        bytes: out,
        change: {
            id: `mike-font-${Date.now()}`,
            insId: ids.join(","),
            deletedText: "",
            insertedText: "",
            contextBefore: "",
            contextAfter: "",
            reason: input.reason,
            format: { font, paragraphs: paragraphCount },
        },
        paragraphCount,
        unmatched,
    };
}

// ---------------------------------------------------------------------------
// Resolve a single tracked change (Accept or Reject)
// ---------------------------------------------------------------------------

/**
 * Walk the XML tree and transform matching w:ins/w:del wrappers for the
 * given change id. Returns { found, updatedTree }.
 */
function resolveInTree(
    doc: XNode[],
    changeIds: string[],
    mode: "accept" | "reject",
): { found: boolean } {
    const ids = new Set(changeIds.map((s) => String(s)));
    let touched = false;

    const rewrite = (parentKids: XNode[]): XNode[] => {
        const out: XNode[] = [];
        for (const n of parentKids) {
            const name = elName(n);
            if (!name) {
                out.push(n);
                continue;
            }

            // Recurse first so nested tables/sdts get processed
            const kids = elChildren(n);
            if (kids.length) {
                const newKids = rewrite(kids);
                if (newKids !== kids) setChildren(n, newKids);
            }

            if (name === "w:rPr") {
                const kids = elChildren(n);
                const change = kids.find(
                    (k) =>
                        elName(k) === "w:rPrChange" &&
                        ids.has(String(elAttrs(k)["@_w:id"] ?? "")),
                );
                if (change) {
                    touched = true;
                    const recorded = elChildren(change).find((k) => elName(k) === "w:rPr");
                    setChildren(
                        n,
                        mode === "accept"
                            ? kids.filter((k) => k !== change)
                            : recorded ? elChildren(recorded) : [],
                    );
                }
            }

            if (name === "w:pPr") {
                const kids = elChildren(n);
                const change = kids.find(
                    (k) =>
                        elName(k) === "w:pPrChange" &&
                        ids.has(String(elAttrs(k)["@_w:id"] ?? "")),
                );
                if (change) {
                    touched = true;
                    setChildren(
                        n,
                        mode === "accept"
                            ? kids.filter((k) => k !== change)
                            : revertParagraphProperties(kids, change),
                    );
                }
            }

            if (name === "w:ins" || name === "w:del") {
                const a = elAttrs(n);
                const wId = String(a["@_w:id"] ?? "");
                if (ids.has(wId)) {
                    touched = true;
                    if (
                        (name === "w:ins" && mode === "accept") ||
                        (name === "w:del" && mode === "reject")
                    ) {
                        // Keep children, drop wrapper. For w:del rejected, we
                        // also need to convert inner w:delText → w:t so the
                        // text reverts to normal body content.
                        const inner =
                            name === "w:del"
                                ? (elChildren(n) as XNode[]).map(unwrapDelText)
                                : (elChildren(n) as XNode[]);
                        for (const c of inner) out.push(c);
                        continue;
                    } else {
                        // accept-del / reject-ins → drop the wrapper and its
                        // inner runs entirely.
                        continue;
                    }
                }
            }

            out.push(n);
        }
        return out;
    };

    for (const top of doc) {
        if (elName(top) !== "w:document") continue;
        const docKids = elChildren(top);
        setChildren(top, rewrite(docKids));
    }

    return { found: touched };
}

/**
 * Rejecting a paragraph-property change restores the properties it recorded.
 * The run properties of the paragraph mark and a section break are not part
 * of w:pPrChange, so they stay as they are.
 */
function revertParagraphProperties(kids: XNode[], change: XNode): XNode[] {
    const recorded = elChildren(change).find((k) => elName(k) === "w:pPr");
    const previous = recorded ? elChildren(recorded) : [];
    const kept = kids.filter((k) => {
        const name = elName(k);
        return name === "w:rPr" || name === "w:sectPr";
    });
    return [...previous, ...kept];
}

function unwrapDelText(n: XNode): XNode {
    const name = elName(n);
    if (!name) return n;
    if (name === "w:r") {
        const kids = elChildren(n).map(unwrapDelText);
        setChildren(n, kids);
        return n;
    }
    if (name === "w:delText") {
        const attrs = elAttrs(n);
        return {
            "w:t": elChildren(n),
            ...(Object.keys(attrs).length ? { [ATTR_KEY]: attrs } : {}),
        };
    }
    return n;
}

export async function resolveTrackedChange(
    bytes: Buffer,
    changeIds: string[],
    mode: "accept" | "reject",
): Promise<{ bytes: Buffer; found: boolean }> {
    const zip = await JSZip.loadAsync(bytes);
    const docXmlFile = getZipEntry(zip, "word/document.xml");
    if (!docXmlFile) throw new Error("document.xml missing from docx");
    const docXmlRaw = await docXmlFile.async("string");

    const parser = createParser();
    const tree = parser.parse(docXmlRaw) as XNode[];

    const { found } = resolveInTree(tree, changeIds, mode);

    const builder = createBuilder();
    const rebuilt = ensureXmlDeclaration(builder.build(tree));
    setZipEntry(zip, "word/document.xml", rebuilt);
    const out = await zip.generateAsync({
        type: "nodebuffer",
        compression: "DEFLATE",
    });
    return { bytes: out, found };
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function ensureXmlDeclaration(xml: string): string {
    if (xml.startsWith("<?xml")) return xml;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${xml}`;
}

function truncate(s: string, n: number): string {
    if (!s) return "";
    return s.length > n ? s.slice(0, n) + "…" : s;
}
