import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
    applyParagraphAlignment,
    applyRunFont,
    applyTrackedEdits,
    resolveTrackedChange,
} from "../docxTrackedChanges";

const W_NS =
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function makeDocx(bodyXml: string, stylesXml?: string): Promise<Buffer> {
    const zip = new JSZip();
    zip.file(
        "word/document.xml",
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
            `<w:document ${W_NS}><w:body>${bodyXml}</w:body></w:document>`,
    );
    if (stylesXml)
        zip.file(
            "word/styles.xml",
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W_NS}>${stylesXml}</w:styles>`,
        );
    return zip.generateAsync({ type: "nodebuffer" });
}

const run = (text: string) =>
    `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

async function documentXml(bytes: Buffer): Promise<string> {
    const zip = await JSZip.loadAsync(bytes);
    return zip.file("word/document.xml")!.async("string");
}

const BODY =
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run("Smlouva o spolupráci")}</w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${run("Title by style")}</w:p>` +
    `<w:p><w:pPr><w:spacing w:after="120"/><w:rPr><w:b/></w:rPr></w:pPr>${run("První odstavec smlouvy.")}</w:p>` +
    `<w:p>${run("Druhý odstavec.")}</w:p>` +
    `<w:p></w:p>` +
    `<w:tbl><w:tr><w:tc><w:p>${run("Podpis")}</w:p></w:tc></w:tr></w:tbl>`;
const STYLES =
    `<w:style w:type="paragraph" w:styleId="Title"><w:pPr><w:jc w:val="center"/></w:pPr></w:style>`;

describe("applyParagraphAlignment", () => {
    it("justifies the body, leaving centered, empty and table paragraphs alone", async () => {
        const bytes = await makeDocx(BODY, STYLES);
        const result = await applyParagraphAlignment(bytes, {
            alignment: "justify",
            paragraphs: "body",
        });
        expect(result.paragraphCount).toBe(2);
        const xml = await documentXml(result.bytes);
        expect(xml.match(/<w:jc w:val="both">/g)).toHaveLength(2);
        expect(xml.match(/<w:pPrChange /g)).toHaveLength(2);
        // jc sits before rPr, and the recorded properties leave rPr out.
        expect(xml).toContain(
            '<w:spacing w:after="120"></w:spacing><w:jc w:val="both"></w:jc><w:rPr><w:b></w:b></w:rPr><w:pPrChange',
        );
        expect(result.change?.insId?.split(",")).toHaveLength(2);
    });

    it("rejecting restores the old properties and accepting keeps the new", async () => {
        const bytes = await makeDocx(BODY, STYLES);
        const aligned = await applyParagraphAlignment(bytes, {
            alignment: "justify",
            paragraphs: "body",
        });
        const ids = aligned.change!.insId!.split(",");

        const rejected = await resolveTrackedChange(aligned.bytes, ids, "reject");
        expect(rejected.found).toBe(true);
        const rejectedXml = await documentXml(rejected.bytes);
        expect(rejectedXml).not.toContain('w:val="both"');
        expect(rejectedXml).not.toContain("pPrChange");
        expect(rejectedXml).toContain('<w:spacing w:after="120"></w:spacing><w:rPr><w:b></w:b></w:rPr>');

        const accepted = await resolveTrackedChange(aligned.bytes, ids, "accept");
        const acceptedXml = await documentXml(accepted.bytes);
        expect(acceptedXml.match(/w:val="both"/g)).toHaveLength(2);
        expect(acceptedXml).not.toContain("pPrChange");
    });

    it("aligns named paragraphs and reports openings that match none", async () => {
        const bytes = await makeDocx(BODY, STYLES);
        const result = await applyParagraphAlignment(bytes, {
            alignment: "justify",
            paragraphs: ["Druhý odstavec", "Neexistuje"],
        });
        expect(result.paragraphCount).toBe(1);
        expect(result.unmatched).toEqual(["Neexistuje"]);
    });

    it("numbers its changes above the document's tracked text changes", async () => {
        const bytes = await makeDocx(BODY, STYLES);
        const edited = await applyTrackedEdits(bytes, [
            { find: "Druhý", replace: "Třetí", context_before: "", context_after: " odstavec" },
        ]);
        const textIds = edited.changes.flatMap((c) => [c.delId, c.insId]).filter(Boolean).map(Number);
        const aligned = await applyParagraphAlignment(edited.bytes, {
            alignment: "justify",
            paragraphs: "body",
        });
        const formatIds = aligned.change!.insId!.split(",").map(Number);
        expect(Math.min(...formatIds)).toBeGreaterThan(Math.max(...textIds));
    });

    it("changes nothing when the paragraphs already have the alignment", async () => {
        const bytes = await makeDocx(`<w:p><w:pPr><w:jc w:val="both"/></w:pPr>${run("Text.")}</w:p>`);
        const result = await applyParagraphAlignment(bytes, { alignment: "justify", paragraphs: "body" });
        expect(result.change).toBeNull();
        expect(result.bytes).toBe(bytes);
    });
});

describe("applyRunFont", () => {
    const body =
        `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>` +
        `<w:r><w:rPr><w:b/></w:rPr><w:t>Čl. I</w:t></w:r>${run(" text")}</w:p>` +
        `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:t>Už je.</w:t></w:r></w:p>` +
        `<w:tbl><w:tr><w:tc><w:p>${run("Podpis")}</w:p></w:tc></w:tr></w:tbl>`;

    it("sets the font on runs and paragraph marks, tables included, as tracked changes", async () => {
        const bytes = await makeDocx(body);
        const result = await applyRunFont(bytes, { font: "Times New Roman", paragraphs: "all" });
        const xml = await documentXml(result.bytes);
        // Two runs and the mark of paragraph 1, the mark of paragraph 2, the run and mark in the table.
        expect(result.change?.insId?.split(",")).toHaveLength(6);
        expect(result.paragraphCount).toBe(3);
        expect(result.change?.format).toEqual({ font: "Times New Roman", paragraphs: 3 });
        expect(xml).toContain(
            '<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"></w:rFonts><w:b></w:b><w:rPrChange',
        );
        // The paragraph mark's rPr follows numPr.
        expect(xml).toMatch(/<\/w:numPr><w:rPr><w:rFonts[^>]*><\/w:rFonts><w:rPrChange/);
    });

    it("rejecting restores the old run properties, accepting keeps the font", async () => {
        const bytes = await makeDocx(body);
        const styled = await applyRunFont(bytes, { font: "Times New Roman", paragraphs: "all" });
        const ids = styled.change!.insId!.split(",");
        const rejected = await documentXml((await resolveTrackedChange(styled.bytes, ids, "reject")).bytes);
        expect(rejected).not.toContain("rPrChange");
        expect(rejected.match(/Times New Roman/g)).toHaveLength(2); // the paragraph that already had it
        expect(rejected).toContain("<w:rPr><w:b></w:b></w:rPr>");
        const accepted = await documentXml((await resolveTrackedChange(styled.bytes, ids, "accept")).bytes);
        expect(accepted).not.toContain("rPrChange");
        expect(accepted).toContain('<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"></w:rFonts><w:b></w:b>');
    });
});
