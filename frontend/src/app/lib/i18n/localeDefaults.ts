// Dates and numbers in the interface's language.
//
// Components format with the browser's own locale: `toLocaleDateString(
// undefined, …)`, `new Intl.NumberFormat(undefined, …)`. That is the
// language of the browser, not of the interface, so a Czech interface in an
// English browser would read "Nov 28, 2026". Like the dictionary
// (domTranslator.ts), the language is applied from outside, so the
// components this fork shares with upstream stay as they are: while a
// language is set here, a call that names no locale gets that one. A call
// that names its locale keeps it.

type LocaleMethod = (
    this: unknown,
    locales?: Intl.LocalesArgument,
    options?: unknown,
) => string;

const METHODS: [object, string][] = [
    [Date.prototype, "toLocaleString"],
    [Date.prototype, "toLocaleDateString"],
    [Date.prototype, "toLocaleTimeString"],
    [Number.prototype, "toLocaleString"],
];

// Formatters only: Intl.PluralRules and Intl.Collator answer questions about
// a language, and code that asks them about English must keep its answer.
const FORMATTERS = [
    "DateTimeFormat",
    "NumberFormat",
    "RelativeTimeFormat",
] as const;

let restore: (() => void) | null = null;

/** Format with `locale` wherever none is named; null gives the browser's back. */
export function setDefaultLocale(locale: string | null): void {
    restore?.();
    restore = null;
    if (!locale) return;

    const undo: (() => void)[] = [];

    for (const [prototype, name] of METHODS) {
        const target = prototype as Record<string, LocaleMethod>;
        const original = target[name];
        target[name] = function (locales, options) {
            return original.call(this, locales ?? locale, options);
        };
        undo.push(() => {
            target[name] = original;
        });
    }

    const intl = Intl as unknown as Record<string, object>;
    for (const name of FORMATTERS) {
        const original = intl[name];
        const named = (args: unknown[]) => [args[0] ?? locale, ...args.slice(1)];
        // A proxy keeps everything else about the constructor: its
        // prototype, `supportedLocalesOf`, use with and without `new`.
        const proxy: object = new Proxy(original, {
            construct: (target, args, newTarget) =>
                Reflect.construct(
                    target as new (...a: unknown[]) => object,
                    named(args),
                    newTarget === proxy ? (target as typeof newTarget) : newTarget,
                ),
            apply: (target, self, args) =>
                Reflect.apply(
                    target as (...a: unknown[]) => unknown,
                    self,
                    named(args),
                ),
        });
        intl[name] = proxy;
        undo.push(() => {
            intl[name] = original;
        });
    }

    restore = () => {
        for (const step of undo.reverse()) step();
    };
}
