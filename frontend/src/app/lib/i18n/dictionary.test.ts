// @vitest-environment node
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createTranslator, type Dictionary } from "./domTranslator";

const read = (name: string) =>
    JSON.parse(
        readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8"),
    );

const dictionary = read("./cs.json") as Dictionary;
const untranslated = read("./cs.untranslated.json") as string[];

const holes = (text: string) =>
    new Set([...text.matchAll(/\{(\d+)\}/g)].map((match) => match[1]));

describe("the Czech dictionary", () => {
    // The interface is written in English, in files this fork shares with
    // upstream, so new text arrives without a translation. This is where
    // that shows: translate what the list names in cs.json, or add it to
    // cs.untranslated.json if it is a name or is not shown to a person.
    it("has every string the interface and the backend show", () => {
        const script = fileURLToPath(
            new URL("../../../../scripts/ui-strings.mjs", import.meta.url),
        );
        const missing = Object.keys(
            JSON.parse(
                execFileSync(process.execPath, [script, "--missing"], {
                    encoding: "utf8",
                    maxBuffer: 64 * 1024 * 1024,
                    stdio: ["ignore", "pipe", "ignore"],
                }),
            ),
        );
        expect(missing).toEqual([]);
    });

    it("places only the values its English string has", () => {
        const wrong: string[] = [];
        for (const [source, value] of Object.entries(dictionary)) {
            const known = holes(source);
            const forms =
                typeof value === "string"
                    ? [value]
                    : [value.one, value.few, value.other];
            for (const form of forms) {
                if (typeof form !== "string" || !form.trim()) wrong.push(source);
                else if ([...holes(form)].some((hole) => !known.has(hole)))
                    wrong.push(source);
            }
        }
        expect(wrong).toEqual([]);
    });

    it("gives plural forms only to a string that counts something", () => {
        const wrong = Object.entries(dictionary)
            .filter(([source, value]) => typeof value !== "string" && !holes(source).size)
            .map(([source]) => source);
        expect(wrong).toEqual([]);
    });

    it("keeps both lists sorted, and a string in one of them only", () => {
        const keys = Object.keys(dictionary);
        expect(keys).toEqual([...keys].sort());
        expect(untranslated).toEqual([...new Set(untranslated)].sort());
        expect(untranslated.filter((text) => text in dictionary)).toEqual([]);
    });

    it("compiles, and calls the product Michal", () => {
        const translate = createTranslator(dictionary);
        expect(translate("Settings")).toBe("Nastavení");
        expect(translate("Mike - Legal AI Platform")).toContain("Michal");
        // No English string may leave the product's English name in Czech.
        const named = Object.entries(dictionary)
            .filter(([, value]) =>
                (typeof value === "string"
                    ? [value]
                    : Object.values(value)
                ).some((form) => /\bMike\b/.test(form)),
            )
            .map(([source]) => source);
        expect(named).toEqual([]);
    });

    it("declines counted things as Czech does", () => {
        const translate = createTranslator(dictionary);
        expect(translate("1 step")).toBe("1 krok");
        expect(translate("3 steps")).toBe("3 kroky");
        expect(translate("7 steps")).toBe("7 kroků");
        expect(translate("Recorded 5 citations")).toBe("Zaznamenáno 5 citací");
    });

    it("translates what the backend answers a person with", () => {
        const translate = createTranslator(dictionary);
        expect(
            translate(
                "Claude stopped responding, so the request was ended. Please try again, or select another model.",
            ),
        ).toContain("Claude přestal odpovídat");
        expect(translate("Chat not found")).not.toBeNull();
        expect(translate("The email or password is incorrect.")).not.toBeNull();
    });

    it("leaves a document's or a chat's own name as it was written", () => {
        const translate = createTranslator(dictionary);
        for (const name of [
            "Case notes.docx",
            "Opening statement.docx",
            "Updated lease agreement",
            "Search warrant memo",
            "Price list",
            "Statement of Work",
            "Delete clause 5 draft",
            "Version history of the SPA",
        ]) {
            expect(translate(name), name).toBeNull();
        }
    });
});
