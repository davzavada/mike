// Lists the interface's English strings, as they reach the DOM, so the Czech
// dictionary (src/app/lib/i18n/cs.json) can be checked against them.
//
//   node scripts/ui-strings.mjs            every string, as JSON
//   node scripts/ui-strings.mjs --missing  only those without a translation
//
// The interface is not written against a translation function: its strings
// are plain JSX and literals, and the dictionary is applied to the rendered
// page (src/app/lib/i18n/domTranslator.ts). This script therefore reads the
// source the way React will render it: JSX text is collapsed like React
// collapses it, and a template literal becomes a pattern with a `{n}` for
// each interpolated value.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.resolve(here, "..");
const ROOTS = [
    path.join(frontend, "src/app"),
    path.resolve(frontend, "../packages/ui/src"),
    path.resolve(frontend, "../packages/client/src"),
];
// The backend writes some of what the interface shows: the `detail` of a 4xx
// answer and a failed turn's message reach the screen as they are. Most of
// its other strings are for the model or the log, so only the places that
// hold a message for a person are read (visitBackend).
const BACKEND_ROOT = path.resolve(frontend, "../backend/src");
const DICTIONARY = path.join(frontend, "src/app/lib/i18n/cs.json");
// Strings that stay English on purpose: names of products, companies and
// models, text written for a developer, and prompts sent to a model.
const UNTRANSLATED = path.join(frontend, "src/app/lib/i18n/cs.untranslated.json");
// Code that never draws on the page: error reporting, server routes, headers.
const SKIPPED_FILES = /(^|\/)(sentry\w*|errorReporting|diagnostic\w*|securityHeaders|backendOrigin|releaseName|LiquidGlassUI)\.tsx?$|\/app\/api\//;

// Attributes and object keys whose string value is shown to a person.
const TEXT_KEYS = new Set([
    "label", "placeholder", "title", "aria-label", "ariaLabel", "alt",
    "description", "tooltip", "heading", "subtitle", "message", "detail",
    "text", "hint", "helperText", "emptyText", "emptyTitle", "emptyDescription",
    "confirmLabel", "cancelLabel", "confirmText", "cancelText", "actionLabel",
    "summary", "caption", "name", "action", "fallback", "body", "note",
    "loadingLabel", "submitLabel", "error", "warning", "success", "header",
    "primaryLabel", "secondaryLabel", "buttonLabel", "tip", "help", "content",
    "displayName", "product", "group", "section", "category", "noun", "verb",
    "children", "value", "prefix", "suffix", "status", "reason", "question",
]);
// Calls whose string arguments are shown to a person.
const TEXT_CALLS = /^(toast|notify\w*|show\w*|set\w*(Error|Message|Notice|Status|Warning)|userFacingApiError|confirm|alert|Error|UserFacingError|describe\w*)$/;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", rarr: "→", larr: "←", middot: "·", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", times: "×", bull: "•", copy: "©" };
const decode = (text) =>
    text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (whole, name) => {
        if (name[0] === "#") {
            const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
            return String.fromCodePoint(code);
        }
        return ENTITIES[name] ?? whole;
    });

/** React's JSX whitespace rule: lines trimmed, blank lines dropped, joined by a space. */
function jsxText(raw) {
    const lines = raw.split(/\r\n|\n|\r/);
    const kept = [];
    lines.forEach((line, index) => {
        let value = line.replace(/\t/g, " ");
        if (index !== 0) value = value.replace(/^[ ]+/, "");
        if (index !== lines.length - 1) value = value.replace(/[ ]+$/, "");
        if (value) kept.push(value);
    });
    return decode(kept.join(" "));
}

/** Worth translating: has a word, and is not a class list, path, id or code. */
function isProse(value, { loose = false } = {}) {
    const text = value.trim();
    if (text.length < 2 || !/[A-Za-z]{2}/.test(text)) return false;
    if (/^[a-z0-9_./:#@\[\]()%!-]+$/.test(text) && !loose) return false; // identifiers, paths
    if (/^(https?:|\/|\.\/|@\/|#)/.test(text)) return false;
    if (/^[a-z]+([A-Z][a-z0-9]+)+$/.test(text)) return false; // camelCase
    if (/^[A-Z0-9_]+$/.test(text) && text.length > 4) return false; // CONSTANTS
    if (!loose && !/[A-Z]/.test(text[0]) && !/\s/.test(text)) return false;
    // Tailwind class lists and CSS.
    if (/(^|\s)(flex|grid|hidden|block|inline|absolute|relative|w-|h-|p[xytblr]?-|m[xytblr]?-|text-|bg-|border|rounded|gap-|items-|justify-|font-|shadow|opacity-|transition|hover:|focus|dark:|min-|max-|overflow|z-|top-|left-|right-|bottom-|space-|size-|shrink|grow|truncate|cursor-|select-|sr-only|animate-|translate|scale-|ring|outline|whitespace|leading-|tracking-|col-|row-|order-|aspect-|object-|fill-|stroke-|@container|group|peer)[\w\[\]:/.%-]*(\s|$)/.test(text) && !/[.?!]$/.test(text)) return false;
    return true;
}

const found = new Map(); // text -> Set(files)
function add(text, file) {
    const value = text.replace(/\s+/g, " ").trim();
    if (!value) return;
    if (!found.has(value)) found.set(value, new Set());
    found.get(value).add(path.relative(path.resolve(frontend, ".."), file));
}

function templateText(node) {
    // `Delete ${count} files` -> "Delete {1} files"
    let out = node.head.text;
    node.templateSpans.forEach((span, index) => {
        out += `{${index + 1}}${span.literal.text}`;
    });
    return out;
}

/** The operands of `a + b + c`, left to right; null when the node is not a `+`. */
function concatenated(node) {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return null;
    const side = (operand) => {
        const inner = ts.isParenthesizedExpression(operand) ? operand.expression : operand;
        return concatenated(inner) ?? [inner];
    };
    return [...side(node.left), ...side(node.right)];
}

function literalText(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    // "Sign-up isn't open yet, " + "because …": one sentence on the page.
    const operands = concatenated(node);
    if (operands) {
        if (!operands.some((operand) => ts.isStringLiteral(operand) || ts.isNoSubstitutionTemplateLiteral(operand) || ts.isTemplateExpression(operand))) return null;
        let hole = 0;
        let out = "";
        for (const operand of operands) {
            if (ts.isStringLiteral(operand) || ts.isNoSubstitutionTemplateLiteral(operand)) out += operand.text;
            else if (ts.isTemplateExpression(operand)) {
                out += operand.head.text;
                for (const span of operand.templateSpans) out += `{${(hole += 1)}}${span.literal.text}`;
            } else out += `{${(hole += 1)}}`;
        }
        return /[A-Za-z]{2}/.test(out.replace(/\{\d+\}/g, "")) ? out : null;
    }
    if (ts.isTemplateExpression(node)) {
        const text = templateText(node);
        // A template that is only holes and punctuation says nothing itself.
        return /[A-Za-z]{2}/.test(text.replace(/\{\d+\}/g, "")) ? text : null;
    }
    return null;
}

/** Strings an expression can evaluate to: through ?:, ||, ??, && and parentheses. */
function expressionStrings(node, out = []) {
    if (!node) return out;
    const text = literalText(node);
    if (text !== null) out.push(text);
    else if (ts.isConditionalExpression(node)) {
        expressionStrings(node.whenTrue, out);
        expressionStrings(node.whenFalse, out);
    } else if (ts.isBinaryExpression(node)) {
        const kind = node.operatorToken.kind;
        if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            expressionStrings(node.left, out);
            expressionStrings(node.right, out);
        }
    } else if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression?.(node)) {
        expressionStrings(node.expression, out);
    }
    return out;
}

function keyName(name) {
    if (!name) return null;
    if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
    if (ts.isJsxNamespacedName?.(name)) return `${name.namespace.text}:${name.name.text}`;
    return null;
}

function visit(node, file) {
    if (ts.isJsxText(node)) {
        const text = jsxText(node.text);
        if (isProse(text, { loose: true })) add(text, file);
    } else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
        for (const text of expressionStrings(node.expression)) if (isProse(text, { loose: true })) add(text, file);
    } else if (ts.isJsxAttribute(node)) {
        const key = keyName(node.name);
        if (key && TEXT_KEYS.has(key) && node.initializer) {
            const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
            for (const text of expressionStrings(value)) if (isProse(text)) add(text, file);
        }
    } else if (ts.isPropertyAssignment(node)) {
        const key = keyName(node.name);
        if (key && TEXT_KEYS.has(key)) {
            for (const text of expressionStrings(node.initializer)) if (isProse(text)) add(text, file);
        }
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : "";
        if (TEXT_CALLS.test(callee)) {
            for (const argument of node.arguments ?? []) {
                for (const text of expressionStrings(argument)) if (isProse(text) && /\s/.test(text)) add(text, file);
            }
        }
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && /(^[A-Z][A-Z0-9_]+$|(Message|Text|Label|Title|Description|Hint|Copy)$)/.test(node.name.text)) {
        // const SESSION_ERROR_MESSAGE = "We could not check your session."
        for (const text of expressionStrings(node.initializer)) if (isProse(text) && /\s/.test(text) && /^[A-Z]/.test(text)) add(text, file);
    } else if (ts.isReturnStatement(node) || ts.isArrowFunction(node)) {
        // Small label helpers: `return "Current session"` / `() => "…"`.
        const value = ts.isReturnStatement(node) ? node.expression : !ts.isBlock(node.body) ? node.body : null;
        for (const text of expressionStrings(value)) if (isProse(text) && /\s/.test(text) && /^[A-Z]/.test(text)) add(text, file);
    }
    else if (ts.isArrayLiteralExpression(node)) {
        // A list of choices: countries, practice areas, languages.
        const items = node.elements.map((element) => (ts.isStringLiteral(element) ? element.text : null));
        if (items.length >= 4 && items.every((item) => item !== null && /^[A-Z].*[a-z]/.test(item))) {
            for (const item of items) if (isProse(item, { loose: true })) add(item, file);
        }
    } else if (concatenated(node) && !concatenated(node.parent) && isShown(node)) {
        const text = literalText(node);
        if (text !== null && isSentence(text)) add(text, file);
    } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && !concatenated(node.parent) && isShown(node)) {
        // A sentence anywhere else: a value in a table of labels, a branch of
        // a helper, a template that builds a line of text.
        const text = literalText(node);
        if (text !== null && (isSentence(text) || (isLabelPosition(node) && isLabel(text)))) add(text, file);
    }
    ts.forEachChild(node, (child) => visit(child, file));
}

// One capitalised word, as a role, a level or a status is named: "Owner",
// "High", "Stopped", "Read-only.", "Continuing...".
const isLabel = (text) => /^[A-Z][a-z]+(-[a-z]+)?[.…:?!]*$/.test(text) && !/(Error|Exception)$/.test(text);

/** Where a single word is a label: a value in a table, a returned or chosen value. Not a comparison or an argument. */
function isLabelPosition(node) {
    let child = node;
    let parent = node.parent;
    while (parent && (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || (ts.isConditionalExpression(parent) && parent.condition !== child) || (ts.isBinaryExpression(parent) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(parent.operatorToken.kind) && parent.right === child))) {
        child = parent;
        parent = parent.parent;
    }
    if (!parent) return false;
    if (ts.isPropertyAssignment(parent)) return parent.initializer === child && !/^(type|kind|role|key|id|code|method|variant|size|side|align|mode|status|state|event|as|tag|format|provider|source|scope|target|rel|autoComplete|inputMode)$/.test(keyName(parent.name) ?? "");
    if (ts.isReturnStatement(parent)) return true;
    if (ts.isArrowFunction(parent)) return parent.body === child;
    if (ts.isVariableDeclaration(parent)) return parent.initializer === child && ts.isIdentifier(parent.name) && /(label|title|text|name|heading|caption|copy|word|noun|verb)$/i.test(parent.name.text);
    return false;
}

// Calls whose strings go to a log or a report, not to the page.
const SILENT_CALLS = /^(console|log\w*|debug|trace|capture\w*|report\w*|setTag|setContext|addBreadcrumb|invariant|assert\w*|describe|it|test|expect|querySelector\w*|closest|matches|getElementById|addEventListener|removeEventListener|dispatchEvent|createElement|setAttribute|getAttribute|startsWith|endsWith|includes|indexOf|split|replace\w*|match|test|RegExp|cn|clsx|twMerge|cva|fetch|apiRequest|push|navigate|redirect|setItem|getItem|removeItem)$/;

/** Whether a string literal can be text a person reads: not an import, a type, a log line or a selector. */
function isShown(node) {
    for (let parent = node.parent; parent; parent = parent.parent) {
        if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isLiteralTypeNode(parent) || ts.isTypeNode(parent)) return false;
        if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
            const callee = parent.expression;
            const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : "";
            const owner = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) ? callee.expression.text : "";
            if (SILENT_CALLS.test(name) || SILENT_CALLS.test(owner)) return false;
        }
        if (ts.isJsxAttribute(parent)) {
            const key = keyName(parent.name) ?? "";
            if (/^(className|class|id|key|href|src|type|role|style|htmlFor|data-.*|d|viewBox|fill|stroke|transform|rel|target|accept|autoComplete|inputMode|pattern)$/.test(key)) return false;
        }
        if (ts.isFunctionLike(parent) || ts.isSourceFile(parent)) break;
    }
    return true;
}

// Backend calls whose string argument is the message a person reads.
const BACKEND_MESSAGE_CALLS = { failure: 1, rateLimitedBody: 0, UserFacingError: 0 };
// const MODEL_REQUIRED_DETAIL = "…", const detail = …
const BACKEND_MESSAGE_NAME = /(_(MESSAGE|DETAIL)|^detail|Detail|^message|Message)$/;
// Files that hold nothing but messages for people, written as small helpers.
const BACKEND_MESSAGE_FILES = /(^|\/)(providerErrors|auth\.messages)\.ts$/;

// "Chat not found", or a template that opens with a name: "{1} stream failed."
const isSentence = (text) => isProse(text) && /\s/.test(text) && /^([A-Z“"]|(\{\d+\} )+[a-z])/.test(text);

function visitBackend(node, file) {
    const strings = (expression) => {
        for (const text of expressionStrings(expression)) if (isSentence(text)) add(text, file);
    };
    if (ts.isPropertyAssignment(node) && keyName(node.name) === "detail") {
        strings(node.initializer);
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : ts.isIdentifier(node.expression) ? node.expression.text : "";
        if (callee in BACKEND_MESSAGE_CALLS) strings(node.arguments?.[BACKEND_MESSAGE_CALLS[callee]]);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && BACKEND_MESSAGE_NAME.test(node.name.text)) {
        strings(node.initializer);
    } else if (BACKEND_MESSAGE_FILES.test(file) && (ts.isReturnStatement(node) || ts.isArrowFunction(node) || ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node))) {
        const value = ts.isReturnStatement(node) ? node.expression : ts.isArrowFunction(node) ? (!ts.isBlock(node.body) ? node.body : null) : node.initializer;
        strings(value);
    }
    ts.forEachChild(node, (child) => visitBackend(child, file));
}

function walk(dir, visitor = visit) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (!["node_modules", "__tests__", "stories"].includes(entry.name)) walk(full, visitor);
        } else if (/\.(tsx|ts)$/.test(entry.name) && !/\.(test|stories|d)\.tsx?$/.test(entry.name) && entry.name !== "domTranslator.ts" && !SKIPPED_FILES.test(full)) {
            const source = ts.createSourceFile(full, fs.readFileSync(full, "utf8"), ts.ScriptTarget.Latest, true, entry.name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
            visitor(source, full);
        }
    }
}

for (const root of ROOTS) if (fs.existsSync(root)) walk(root);
if (fs.existsSync(BACKEND_ROOT)) walk(BACKEND_ROOT, visitBackend);

const dictionary = fs.existsSync(DICTIONARY) ? JSON.parse(fs.readFileSync(DICTIONARY, "utf8")) : {};
const untranslated = new Set(fs.existsSync(UNTRANSLATED) ? JSON.parse(fs.readFileSync(UNTRANSLATED, "utf8")) : []);
for (const text of untranslated) found.delete(text);
const missingOnly = process.argv.includes("--missing");
const byArea = process.argv.includes("--areas");
const rows = [...found.entries()]
    .filter(([text]) => !missingOnly || !(text in dictionary))
    .sort(([a], [b]) => a.localeCompare(b));

if (byArea) {
    const areas = new Map();
    for (const [, files] of rows) {
        const first = [...files][0].split("/");
        const area = first.slice(0, first[0] === "packages" ? 2 : 5).join("/");
        areas.set(area, (areas.get(area) ?? 0) + 1);
    }
    for (const [area, count] of [...areas].sort((a, b) => b[1] - a[1])) console.log(String(count).padStart(5), area);
    console.log(String(rows.length).padStart(5), "total");
} else {
    console.log(JSON.stringify(Object.fromEntries(rows.map(([text, files]) => [text, [...files]])), null, 1));
}
if (missingOnly) console.error(`${rows.length} of ${found.size} strings have no translation.`);
