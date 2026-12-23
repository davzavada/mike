// Shows the interface in another language by translating the rendered page.
//
// The interface's strings are plain English in the components, most of them
// in files this fork shares with upstream. Rather than wrap every string in
// a translation call, the dictionary (cs.json) is applied to the DOM: a text
// node or attribute whose whole text is a known English string is replaced
// by its translation, and a MutationObserver keeps up with what React
// renders afterwards. A string without a translation stays English.
//
// React does not notice: it compares what it rendered last time with what it
// renders now, not with the DOM, and it keeps the nodes it created. When it
// does write a new English text, the observer translates that too.

export type PluralForms = { one: string; few: string; other: string };
export type Dictionary = Record<string, string | PluralForms>;
/**
 * Says whether a value found inside a text is one the interface put there,
 * for a caller that can tell: the page knows that "Contract.pdf" in the
 * label "Delete Contract.pdf" is a name it shows next to the button.
 */
export type OwnValue = (value: string) => boolean;

/**
 * `composed` says the interface is known to have put the text together (a
 * placeholder), or tells for each value inside it (OwnValue). Without it,
 * only a value the dictionary knows counts as the interface's.
 */
export type Translate = (
    text: string,
    composed?: boolean | OwnValue,
) => string | null;

const HOLE = /\{(\d+)\}/;
const HOLES = /\{(\d+)\}/g;

type Pattern = {
    regex: RegExp;
    /** The hole number each capture group stands for. */
    holes: string[];
    value: string | PluralForms;
    /**
     * One word around a free value ("Open {1}", "Case {1}", "{1} list") is
     * also how a name a person gave something can read: a document called
     * "Case notes.docx", a chat called "Open questions on the lease". Such
     * a pattern is only used where the value shows the interface wrote the
     * text (guardedValue), so that a name is never shown altered.
     */
    guarded: boolean;
};

const SEPARATOR = " · ";
// How deep a value inside a value is still looked up.
const MAX_DEPTH = 2;
const NUMBER = "([\\d.,\\u00a0 ]*\\d%?)";
// A count, or a date and time in digits: "3", "42%", "28. 11. 2026 14:05".
const NUMERIC = /^[\d.,:/\u00a0\u202f -]*\d(\s?[AP]M)?%?$/i;
const URL_VALUE = /^https?:\/\/\S+$/;
const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Punctuation that gives a pattern a shape a name does not have:
// "Document: {1}", "Default ({1})", "delete “{1}”", "Delete {1}?".
const STRUCTURE = /[:()“”"·—?]/;

const escapeRegex = (text: string) =>
    text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Czech: 1 dokument, 2–4 dokumenty, 5 dokumentů. */
function pluralForm(count: number, forms: PluralForms): string {
    if (count === 1) return forms.one;
    if (Number.isInteger(count) && count >= 2 && count <= 4) return forms.few;
    return forms.other;
}

function compilePattern(source: string, value: string | PluralForms): Pattern {
    const holes: string[] = [];
    const staticText = source.replace(HOLES, "");
    // A pattern that is all but holes ("{1} of {2}") would also match a title
    // such as "Statement of Work", so its holes only take numbers. So does
    // the count of a pattern with plural forms: "{1} documents" is "3
    // documents", not a folder called "Signed documents".
    const weak = staticText.replace(/[^A-Za-z]/g, "").length < 3;
    const counted = typeof value !== "string";
    const regex = source
        .split(HOLES)
        .map((part, index) => {
            if (index % 2 === 0) return escapeRegex(part);
            holes.push(part);
            if (weak || (counted && holes.length === 1)) return NUMBER;
            // A hole right after a letter is an English ending ("project{2}"
            // with "s" or nothing) and may be empty.
            return /[A-Za-z]$/.test(source.split(HOLES)[index - 1] ?? "")
                ? "(.*?)"
                : "(.+?)";
        })
        .join("");
    const words = staticText.split(/[^A-Za-z]+/).filter((word) => word.length > 1);
    const guarded =
        !weak && !counted && words.length <= 1 && !STRUCTURE.test(staticText);
    return { regex: new RegExp(`^${regex}$`, "s"), holes, value, guarded };
}

/**
 * A function from an English string to its translation, or null when the
 * dictionary has none. A key with `{1}`, `{2}` is a pattern: each stands for
 * an interpolated value, which the translation places with the same marks.
 * A pattern's translation may give Czech plural forms; the first numeric
 * value picks the form.
 */
export function createTranslator(dictionary: Dictionary): Translate {
    const exact = new Map<string, string>();
    const patterns: Pattern[] = [];
    for (const [source, value] of Object.entries(dictionary)) {
        if (HOLE.test(source)) patterns.push(compilePattern(source, value));
        else if (typeof value === "string") exact.set(source, value);
    }
    // Longer static text first: the more specific pattern wins.
    patterns.sort((a, b) => b.regex.source.length - a.regex.source.length);
    const cache = new Map<string, string | null>();

    // A value only the interface puts there: a number, a link, an address, or another
    // of its own strings ("Delete {1}" with "Project", "Couldn't {1}" with
    // "delete 3 projects").
    const guardedValue = (value: string, depth: number) =>
        value === "" ||
        NUMERIC.test(value) ||
        URL_VALUE.test(value) ||
        EMAIL_VALUE.test(value) ||
        exact.has(value) ||
        (depth < MAX_DEPTH && lookup(value, false, depth + 1) !== null);

    const lookup = (
        text: string,
        composed: boolean | OwnValue,
        depth = 0,
    ): string | null => {
        const known = exact.get(text);
        if (known !== undefined) return known;
        for (const pattern of patterns) {
            const match = pattern.regex.exec(text);
            if (!match) continue;
            const values = new Map(
                pattern.holes.map((hole, index) => [hole, match[index + 1]]),
            );
            if (
                pattern.guarded &&
                composed !== true &&
                ![...values.values()].every(
                    (value) =>
                        guardedValue(value, depth) ||
                        (composed !== false && composed(value)),
                )
            )
                continue;
            let template: string;
            if (typeof pattern.value === "string") template = pattern.value;
            else {
                const count = [...values.values()]
                    .map((value) => Number(value.replace(",", ".")))
                    .find((value) => !Number.isNaN(value));
                template = pluralForm(count ?? 0, pattern.value);
            }
            return template.replace(HOLES, (_, hole: string) => {
                const value = values.get(hole) ?? "";
                // An interpolated value may itself be a known string
                // ("Delete {1}" with "Project") or fit a pattern of its own.
                // The value is not known to be composed, whatever the text
                // around it is: "Select {1}" with a project called "Search
                // warrant memo" leaves the project's name alone.
                return (
                    exact.get(value) ??
                    (depth < MAX_DEPTH && value
                        ? lookup(value, false, depth + 1)
                        : null) ??
                    value
                );
            });
        }
        // A status line joined from parts: "Resumed · Stopped · 3 steps".
        if (text.includes(SEPARATOR)) {
            const parts = text.split(SEPARATOR);
            const shown = parts.map((part) => lookup(part, composed, depth));
            if (shown.some((part) => part !== null))
                return parts
                    .map((part, index) => shown[index] ?? part)
                    .join(SEPARATOR);
        }
        return null;
    };

    return (text, composed = false) => {
        const core = text.trim();
        if (!core) return null;
        const normalized = core.replace(/\s+/g, " ");
        let translated: string | null | undefined;
        if (typeof composed === "function") {
            // The answer depends on the page around the text: not cached.
            translated = lookup(normalized, composed);
        } else {
            const cacheKey = (composed ? "c" : "t") + normalized;
            translated = cache.get(cacheKey);
            if (translated === undefined) {
                translated = lookup(normalized, composed);
                if (cache.size > 5000) cache.clear();
                cache.set(cacheKey, translated);
            }
        }
        if (translated === null || translated === normalized) return null;
        // The node's own leading and trailing space separates it from its
        // neighbours ("42" + "% used"), so it is kept.
        const start = text.length - text.trimStart().length;
        const end = text.trimEnd().length;
        return text.slice(0, start) + translated + text.slice(end);
    };
}

const ATTRIBUTES = [
    "placeholder",
    "title",
    "aria-label",
    "aria-description",
    "alt",
] as const;

// A placeholder is always the interface's own words ("Search projects...").
// A label or a tooltip may be ("Delete Contract.pdf") or may just repeat a
// name ("Search warrant memo"), so a value in one counts as the interface's
// only when the page shows that value on its own nearby (shownNear).
const COMPOSED_ATTRIBUTES = new Set<string>(["placeholder"]);

// How far up from an element, and through how much text, a name is looked for.
const NEAR_LEVELS = 8;
const NEAR_TEXT_NODES = 1500;

/**
 * Whether `value` is the whole text of something shown near `element`: the
 * row's own title next to its "Delete …" button. Part of a longer text does
 * not count, or "warrant memo" would be found inside "Search warrant memo".
 */
function shownNear(element: Element, value: string): boolean {
    const wanted = value.trim();
    if (wanted.length < 2) return false;
    let visited = 0;
    let checked: Element | null = null;
    let scope: Element | null = element;
    for (let level = 0; scope && level < NEAR_LEVELS; level += 1) {
        const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            // Already read as part of the level below.
            if (checked?.contains(node)) continue;
            if ((node.nodeValue ?? "").trim() === wanted) return true;
            visited += 1;
            if (visited > NEAR_TEXT_NODES) return false;
        }
        checked = scope;
        scope = scope.parentElement;
    }
    return false;
}

// What a person or a model wrote is never translated: answers, messages,
// documents, editors and code. Interface text lives outside these.
const CONTENT = [
    "script",
    "style",
    "noscript",
    "pre",
    "code",
    "textarea",
    '[contenteditable]:not([contenteditable="false"])',
    "[data-no-translate]",
    '[translate="no"]',
    ".prose",
    ".whitespace-pre-wrap",
    ".markdown-editor-content",
    ".docx-editor",
    ".fortune-container",
    ".textLayer",
    "[data-case-text-body]",
].join(", ");

// The interface's own controls inside such content, for example the comment
// column docked in the document viewer.
const INTERFACE = "[data-translate]";

const inContent = (element: Element) =>
    element
        .closest(`${CONTENT}, ${INTERFACE}`)
        ?.matches(`:not(${INTERFACE})`) ?? false;

const EDITOR = '[contenteditable]:not([contenteditable="false"])';
const FIELDS = `textarea, ${EDITOR}`;

type Shown = { source: string; shown: string };

const hasKey = (node: object, prefix: string) =>
    Object.keys(node).some((key) => key.startsWith(prefix));

/**
 * Whether React has taken this element over. On a server-rendered page React
 * checks each part's text against what it is about to render, part by part
 * and not all at once; text translated before that check would fail it and
 * make React throw the part away. React marks each element it has checked
 * or created, and only those are translated.
 */
const isReactOwned = (element: Element) => hasKey(element, "__reactFiber$");

/** A page React renders, as opposed to a document without React (tests). */
const isReactPage = (root: Node) => {
    const document = root.ownerDocument ?? (root as Document);
    return (
        hasKey(document, "__reactContainer$") ||
        (document.body !== null && hasKey(document.body, "__reactContainer$"))
    );
};

// How long parts React has not reached yet are looked at again.
const RETRY_DELAYS_MS = [50, 150, 400, 1000, 2000, 4000, 8000, 15000, 30000];

export type PageTranslatorOptions = {
    translate: Translate;
    /**
     * The product's name where it stands alone as a heading. Kept apart from
     * the dictionary so that a person called Mike keeps their name.
     */
    brand?: { source: string; shown: string; within: string };
};

/**
 * Translate `root` and keep it translated. Returns the function that stops
 * and puts every string back as React rendered it.
 */
export function translatePage(
    root: HTMLElement,
    { translate, brand }: PageTranslatorOptions,
): () => void {
    const texts = new Map<Text, Shown>();
    const attributes = new Map<Element, Map<string, Shown>>();
    const waitsForReact = isReactPage(root);
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // Set when something was left for React to reach first.
    let leftForLater = false;

    const ready = (element: Element) => {
        // An editor builds its own field in the browser: React never takes
        // it over, and there is no server-rendered copy for it to check.
        if (!waitsForReact || isReactOwned(element) || element.matches(EDITOR))
            return true;
        leftForLater = true;
        return false;
    };

    const translated = (
        text: string,
        element: Element,
        composed: boolean | OwnValue = false,
    ): string | null => {
        if (brand && text.trim() === brand.source && element.closest(brand.within)) {
            return text.replace(brand.source, brand.shown);
        }
        return translate(text, composed);
    };

    const textNode = (node: Text) => {
        const parent = node.parentElement;
        if (!parent || inContent(parent) || !ready(parent)) return;
        const current = node.nodeValue ?? "";
        const record = texts.get(node);
        // Our own write, seen again by the observer.
        if (record?.shown === current) return;
        const next = translated(current, parent);
        if (next === null) {
            texts.delete(node);
            return;
        }
        texts.set(node, { source: current, shown: next });
        node.nodeValue = next;
    };

    const attribute = (element: Element, name: string) => {
        const current = element.getAttribute(name);
        const records = attributes.get(element);
        if (current === null) {
            records?.delete(name);
            return;
        }
        if (records?.get(name)?.shown === current) return;
        // A text field holds what a person writes, but its own placeholder
        // and label are the interface's.
        const holder = element.matches(FIELDS) ? element.parentElement : element;
        if ((holder && inContent(holder)) || !ready(element)) return;
        const next = translated(
            current,
            element,
            COMPOSED_ATTRIBUTES.has(name) ||
                ((value: string) => shownNear(element, value)),
        );
        if (next === null) {
            records?.delete(name);
            return;
        }
        const kept = records ?? new Map<string, Shown>();
        kept.set(name, { source: current, shown: next });
        attributes.set(element, kept);
        element.setAttribute(name, next);
    };

    const element = (node: Element) => {
        for (const name of ATTRIBUTES) {
            if (node.hasAttribute(name)) attribute(node, name);
        }
    };

    const subtree = (node: Node) => {
        if (node.nodeType === Node.TEXT_NODE) return textNode(node as Text);
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        element(node as Element);
        const walker = document.createTreeWalker(
            node,
            NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
        );
        for (let next = walker.nextNode(); next; next = walker.nextNode()) {
            if (next.nodeType === Node.TEXT_NODE) textNode(next as Text);
            else element(next as Element);
        }
    };

    const observer = new MutationObserver((records) => {
        for (const record of records) {
            if (record.type === "characterData") {
                if (record.target.nodeType === Node.TEXT_NODE)
                    textNode(record.target as Text);
            } else if (record.type === "attributes") {
                if (record.attributeName)
                    attribute(record.target as Element, record.attributeName);
            } else {
                record.addedNodes.forEach(subtree);
            }
        }
        // Nodes React has dropped are forgotten with their originals.
        if (texts.size > 2000) {
            for (const node of texts.keys()) {
                if (!node.isConnected) texts.delete(node);
            }
        }
        if (attributes.size > 2000) {
            for (const node of attributes.keys()) {
                if (!node.isConnected) attributes.delete(node);
            }
        }
    });

    // React's check changes nothing in the page, so nothing announces that a
    // part has become ready: the page is read again, at growing intervals,
    // until nothing was left or the intervals run out.
    const scan = () => {
        leftForLater = false;
        subtree(root);
        if (!leftForLater || retry >= RETRY_DELAYS_MS.length) return;
        retryTimer = setTimeout(scan, RETRY_DELAYS_MS[retry]);
        retry += 1;
    };

    scan();
    observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [...ATTRIBUTES],
    });

    return () => {
        clearTimeout(retryTimer);
        observer.disconnect();
        for (const [node, record] of texts) {
            if (node.nodeValue === record.shown) node.nodeValue = record.source;
        }
        for (const [node, records] of attributes) {
            for (const [name, record] of records) {
                if (node.getAttribute(name) === record.shown)
                    node.setAttribute(name, record.source);
            }
        }
        texts.clear();
        attributes.clear();
    };
}
