import { afterEach, describe, expect, it, vi } from "vitest";
import { createTranslator, translatePage } from "./domTranslator";

const translate = createTranslator({
    Save: "Uložit",
    "Saving…": "Ukládání…",
    Project: "Projekt",
    "Search documents": "Hledat dokumenty",
    "% used": "% využito",
    "{1} documents": {
        one: "{1} dokument",
        few: "{1} dokumenty",
        other: "{1} dokumentů",
    },
    "Delete {1}?": "Smazat {1}?",
    "{1} of {2}": "{1} z {2}",
    "delete {1} project{2}": {
        one: "smazat {1} projekt",
        few: "smazat {1} projekty",
        other: "smazat {1} projektů",
    },
    "Shared by {2} on {1}": "Sdílel(a) {2} dne {1}",
});

describe("createTranslator", () => {
    it("translates a known string and leaves an unknown one alone", () => {
        expect(translate("Save")).toBe("Uložit");
        expect(translate("Something else")).toBeNull();
        expect(translate("   ")).toBeNull();
    });

    it("keeps the space that separates a node from its neighbours", () => {
        expect(translate(" Save ")).toBe(" Uložit ");
        expect(translate("Search\n   documents")).toBe("Hledat dokumenty");
    });

    it("picks the Czech plural form from the count", () => {
        expect(translate("1 documents")).toBe("1 dokument");
        expect(translate("3 documents")).toBe("3 dokumenty");
        expect(translate("5 documents")).toBe("5 dokumentů");
        expect(translate("0 documents")).toBe("0 dokumentů");
        // An English ending the Czech forms leave out, or no ending at all.
        expect(translate("delete 3 projects")).toBe("smazat 3 projekty");
        expect(translate("delete 1 project")).toBe("smazat 1 projekt");
        // A folder's name, not a count.
        expect(translate("Signed documents")).toBeNull();
    });

    it("places interpolated values, translating one that is itself known", () => {
        expect(translate("Delete Annual report.pdf?")).toBe(
            "Smazat Annual report.pdf?",
        );
        expect(translate("Delete Project?")).toBe("Smazat Projekt?");
        expect(translate("Shared by Jana on 3 May")).toBe(
            "Sdílel(a) Jana dne 3 May",
        );
    });

    it("translates a value that fits a pattern of its own", () => {
        const nested = createTranslator({
            "Couldn't {1}": "Nepodařilo se {1}",
            "delete {1} project{2}": {
                one: "smazat {1} projekt",
                few: "smazat {1} projekty",
                other: "smazat {1} projektů",
            },
            "Updated {1}": "Aktualizováno {1}",
        });
        expect(nested("Couldn't delete 3 projects")).toBe(
            "Nepodařilo se smazat 3 projekty",
        );
        // A date in digits is the interface's value; a name is not.
        expect(nested("Updated 28. 11. 2026 14:05")).toBe(
            "Aktualizováno 28. 11. 2026 14:05",
        );
        expect(nested("Updated lease agreement")).toBeNull();
    });

    it("translates the parts of a line joined with a middle dot", () => {
        expect(translate("Save · 3 documents")).toBe("Uložit · 3 dokumenty");
        // A part it does not know stays as it is.
        expect(translate("Save · Annual report.pdf")).toBe(
            "Uložit · Annual report.pdf",
        );
        expect(translate("Annual report.pdf · v2")).toBeNull();
    });

    it("lets a pattern that is mostly values match numbers only", () => {
        expect(translate("3 of 10")).toBe("3 z 10");
        // A title, not a count: it must not become "Statement z Work".
        expect(translate("Statement of Work")).toBeNull();
    });
});

describe("a name a person gave something", () => {
    const guarded = createTranslator({
        Project: "Projekt",
        "Delete {1}": "Smazat {1}",
        "Case {1}": "Případ {1}",
        "{1} list": "Seznam: {1}",
        "Fetching {1}": "Načítání {1}",
        "Document: {1}": "Dokument: {1}",
        "Created by {1}": "Vytvořil(a) {1}",
    });

    it("is not rewritten by a one-word pattern it happens to fit", () => {
        expect(guarded("Delete key clauses memo")).toBeNull();
        expect(guarded("Case notes.docx")).toBeNull();
        expect(guarded("Price list")).toBeNull();
    });

    it("leaves the pattern working where the value is the interface's own", () => {
        expect(guarded("Delete Project")).toBe("Smazat Projekt");
        expect(guarded("Case 12")).toBe("Případ 12");
        expect(guarded("Fetching https://example.com/a")).toBe(
            "Načítání https://example.com/a",
        );
    });

    it("leaves a pattern with more words or its own punctuation working", () => {
        expect(guarded("Created by Jana Nováková")).toBe(
            "Vytvořil(a) Jana Nováková",
        );
        expect(guarded("Document: Case notes.docx")).toBe(
            "Dokument: Case notes.docx",
        );
    });

    it("is rewritten in text the interface is known to have composed", () => {
        expect(guarded("Delete Contract.pdf", true)).toBe("Smazat Contract.pdf");
    });

    it("is kept inside a label built around it", () => {
        const named = createTranslator({
            "Select {1}": "Vybrat {1}",
            "Search {1}": "Hledat {1}",
            "Version {1}": "Verze {1}",
        });
        const own = (value: string) =>
            ["Search warrant memo", "Version history of the SPA"].includes(value);
        expect(named("Select Search warrant memo", own)).toBe(
            "Vybrat Search warrant memo",
        );
        expect(named("Select Version history of the SPA", own)).toBe(
            "Vybrat Version history of the SPA",
        );
        // The label is the name itself, perhaps with more after it.
        expect(named("Search warrant memo", own)).toBeNull();
        expect(named("Search warrant memo: Was it specific?", own)).toBeNull();
    });

    it("does not look for a one-character name, nor read the whole page for one", () => {
        const filler = Array.from({ length: 1600 }, (_, index) => `<i>${index}</i>`).join("");
        document.body.innerHTML = `
            <div><button aria-label="Delete X">x</button><span>X</span></div>
            <div>${filler}<button aria-label="Delete Far.pdf">x</button></div>
            <span>Far.pdf</span>`;
        const stop = translatePage(document.body, { translate: guarded });
        const [short, far] = document.querySelectorAll("button");
        // Too short to tell a name from a word: nothing proves the label was
        // built around it, so it stays whole.
        expect(short.getAttribute("aria-label")).toBe("Delete X");
        // The name is shown, but past the text the search reads.
        expect(far.getAttribute("aria-label")).toBe("Delete Far.pdf");
        stop();
        document.body.innerHTML = "";
    });

    it("keeps its text, its tooltip and a label that repeats it", () => {
        document.body.innerHTML = `
            <ul>
              <li>
                <a title="Delete key clauses memo" aria-label="Delete key clauses memo">Delete key clauses memo</a>
                <button aria-label="Delete Contract.pdf" title="Delete Contract.pdf">x</button>
                <span>Contract.pdf</span>
              </li>
              <li><button aria-label="Delete Lease.pdf">x</button></li>
            </ul>`;
        const stop = translatePage(document.body, { translate: guarded });
        const link = document.querySelector("a")!;
        const [named, unnamed] = document.querySelectorAll("button");
        expect(link.textContent).toBe("Delete key clauses memo");
        expect(link.title).toBe("Delete key clauses memo");
        expect(link.getAttribute("aria-label")).toBe("Delete key clauses memo");
        // "Contract.pdf" is shown in the row, so the label was built around it.
        expect(named.getAttribute("aria-label")).toBe("Smazat Contract.pdf");
        expect(named.title).toBe("Smazat Contract.pdf");
        // Nothing shows that "Lease.pdf" is a name: the label stays whole.
        expect(unnamed.getAttribute("aria-label")).toBe("Delete Lease.pdf");
        stop();
    });
});

describe("translatePage", () => {
    let stop: (() => void) | undefined;

    afterEach(() => {
        stop?.();
        stop = undefined;
        document.body.innerHTML = "";
    });

    const start = (html: string) => {
        document.body.innerHTML = html;
        stop = translatePage(document.body, {
            translate,
            brand: { source: "Mike", shown: "Michal", within: "h1" },
        });
    };
    // MutationObserver callbacks run as microtasks.
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    it("translates the interface's own controls inside a document viewer", () => {
        start(
            '<div class="docx-editor"><p>Save</p><aside data-translate title="Save"><b>Save</b><i data-no-translate>Project</i></aside></div>',
        );
        expect(document.querySelector("p")!.textContent).toBe("Save");
        expect(document.querySelector("aside")!.title).toBe("Uložit");
        expect(document.querySelector("b")!.textContent).toBe("Uložit");
        expect(document.querySelector("i")!.textContent).toBe("Project");
    });

    it("translates text and the attributes a person reads", () => {
        start(
            '<button title="Save">Save</button><input placeholder="Search documents" aria-label="Search documents">',
        );
        const button = document.querySelector("button")!;
        expect(button.textContent).toBe("Uložit");
        expect(button.title).toBe("Uložit");
        const input = document.querySelector("input")!;
        expect(input.placeholder).toBe("Hledat dokumenty");
        expect(input.getAttribute("aria-label")).toBe("Hledat dokumenty");
    });

    it("keeps up with what is rendered afterwards", async () => {
        start("<button>Save</button>");
        const button = document.querySelector("button")!;
        // React writing a new text into the node it created.
        button.firstChild!.nodeValue = "Saving…";
        await settled();
        expect(button.textContent).toBe("Ukládání…");

        const added = document.createElement("p");
        added.textContent = "2 documents";
        document.body.append(added);
        await settled();
        expect(added.textContent).toBe("2 dokumenty");

        button.setAttribute("title", "Save");
        await settled();
        expect(button.title).toBe("Uložit");
    });

    it("translates a text field's placeholder, not what is typed in it", () => {
        start('<textarea placeholder="Search documents">Save</textarea>');
        const field = document.querySelector("textarea")!;
        expect(field.placeholder).toBe("Hledat dokumenty");
        expect(field.textContent).toBe("Save");
    });

    it("leaves what a person or a model wrote untouched", () => {
        start(
            '<div class="prose"><p>Save</p></div><p class="whitespace-pre-wrap">Save</p><textarea>Save</textarea><pre>Save</pre><div contenteditable="true">Save</div><p data-no-translate>Save</p>',
        );
        for (const node of document.body.children) {
            expect(node.textContent).toBe("Save");
        }
    });

    it("renames the product in its heading, not a person called Mike", () => {
        start("<h1><span>Mike</span></h1><p>Mike</p>");
        expect(document.querySelector("h1")!.textContent).toBe("Michal");
        expect(document.querySelector("p")!.textContent).toBe("Mike");
    });

    it("waits for React to take a server-rendered part over", async () => {
        vi.useFakeTimers();
        // The marks React leaves: one on the page it renders, one on each
        // element it has checked or created.
        const mark = (node: object, key: string) =>
            Object.defineProperty(node, key, {
                value: {},
                enumerable: true,
                configurable: true,
            });
        mark(document, "__reactContainer$test");
        try {
            document.body.innerHTML =
                '<button id="ready">Save</button><button id="later" title="Save">Save</button>';
            mark(document.querySelector("#ready")!, "__reactFiber$test");
            stop = translatePage(document.body, { translate });
            expect(document.querySelector("#ready")!.textContent).toBe("Uložit");
            const later = document.querySelector<HTMLElement>("#later")!;
            expect(later.textContent).toBe("Save");
            expect(later.title).toBe("Save");

            // React reaches it without changing the page; the next look
            // finds it ready.
            mark(later, "__reactFiber$test");
            await vi.advanceTimersByTimeAsync(60);
            expect(later.textContent).toBe("Uložit");
            expect(later.title).toBe("Uložit");
        } finally {
            vi.useRealTimers();
            delete (document as unknown as Record<string, unknown>)[
                "__reactContainer$test"
            ];
        }
    });

    it("puts the English back when it stops", async () => {
        start('<button title="Save">Save</button><p>4 documents</p>');
        stop!();
        stop = undefined;
        expect(document.querySelector("button")!.textContent).toBe("Save");
        expect(document.querySelector("button")!.title).toBe("Save");
        expect(document.querySelector("p")!.textContent).toBe("4 documents");

        // And no longer follows the page.
        document.querySelector("p")!.firstChild!.nodeValue = "Save";
        await settled();
        expect(document.querySelector("p")!.textContent).toBe("Save");
    });
});

describe("createTranslator edge cases", () => {
    it("ignores plural forms given for a string without a count", () => {
        const plural = createTranslator({
            Files: { one: "Soubor", few: "Soubory", other: "Souborů" },
        });
        expect(plural("Files")).toBeNull();
    });

    it("leaves an empty ending empty and a missing value blank", () => {
        expect(translate("delete 1 project")).toBe("smazat 1 projekt");
        const extra = createTranslator({ "Open the file {1}": "Otevřít soubor {1}{2}" });
        expect(extra("Open the file 7")).toBe("Otevřít soubor 7");
    });

    it("keeps translating after its cache fills up", () => {
        for (let index = 0; index < 5002; index += 1) translate(`Unknown ${index}`);
        expect(translate("Save")).toBe("Uložit");
    });
});

describe("translatePage bookkeeping", () => {
    let stop: (() => void) | undefined;
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

    afterEach(() => {
        stop?.();
        stop = undefined;
        document.body.innerHTML = "";
    });

    it("forgets an attribute React removes, translated or not", async () => {
        document.body.innerHTML = '<button title="Save">Save</button><a title="Elsewhere">x</a>';
        stop = translatePage(document.body, { translate });
        const button = document.querySelector("button")!;
        const link = document.querySelector("a")!;
        button.removeAttribute("title");
        link.removeAttribute("title");
        await settled();
        expect(button.hasAttribute("title")).toBe(false);
        // Stopping restores nothing that is gone.
        stop();
        stop = undefined;
        expect(button.hasAttribute("title")).toBe(false);
        expect(button.textContent).toBe("Save");
    });

    it("translates a text node added on its own and ignores comments", async () => {
        document.body.innerHTML = "<div></div>";
        stop = translatePage(document.body, { translate });
        const comment = document.createComment("Save");
        document.body.append(document.createTextNode("Save"), comment);
        await settled();
        comment.data = "Save again";
        await settled();
        expect(document.body.lastChild).toBe(comment);
        expect(comment.data).toBe("Save again");
        expect(document.body.childNodes[1].nodeValue).toBe("Uložit");
    });

    it("forgets nodes React dropped once it has seen many", async () => {
        document.body.innerHTML = Array.from(
            { length: 2001 },
            () => '<button title="Save">Save</button>',
        ).join("");
        stop = translatePage(document.body, { translate });
        document.body.innerHTML = "";
        const added = document.createElement("p");
        added.textContent = "Save";
        document.body.append(added);
        await settled();
        expect(added.textContent).toBe("Uložit");
        stop();
        stop = undefined;
        expect(added.textContent).toBe("Save");
    });
});
