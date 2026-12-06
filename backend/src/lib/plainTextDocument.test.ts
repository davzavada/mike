import { describe, expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  decodePlainText,
  plainTextToHtml,
  plainTextToPdf,
} from "./plainTextDocument";
import { contentTypeForDocumentType, isPlainTextDocumentType } from "./documentTypes";
import { extractDocumentText } from "./extraction/documentText";

describe("plain-text documents", () => {
  it("reads UTF-8 with or without a BOM, UTF-16 and old Czech encodings", () => {
    expect(decodePlainText(Buffer.from("Žluťoučký kůň\r\n"))).toBe("Žluťoučký kůň\n");
    expect(
      decodePlainText(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("§ 2586")])),
    ).toBe("§ 2586");
    expect(
      decodePlainText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("ahoj", "utf16le")])),
    ).toBe("ahoj");
    // "Žluťoučký" in Windows-1250
    expect(decodePlainText(Buffer.from([0x8e, 0x6c, 0x75, 0x9d, 0x6f, 0x75, 0xe8, 0x6b, 0xfd]))).toBe(
      "Žluťoučký",
    );
  });

  it("escapes the text it prints", () => {
    const html = plainTextToHtml("<b>a & b</b>");
    expect(html).toContain("&lt;b&gt;a &amp; b&lt;/b&gt;");
    expect(html).not.toContain("<b>a");
  });

  it("prints the decoded text through the converter", async () => {
    let printed = "";
    const pdf = await plainTextToPdf(Buffer.from("# Nadpis\nText"), async (input, out) => {
      printed = await readFile(input, "utf8");
      const output = join(out, "..", "out.pdf");
      await writeFile(output, "%PDF-fake");
      return output;
    });
    expect(printed).toContain("# Nadpis\nText");
    expect(pdf.toString()).toBe("%PDF-fake");
  });

  it("is an allowed type whose text is the file", async () => {
    expect(isPlainTextDocumentType("MD")).toBe(true);
    expect(contentTypeForDocumentType("txt")).toBe("text/plain");
    const raw = Uint8Array.from(Buffer.from("Smlouva o dílo")).buffer;
    expect((await extractDocumentText(raw, "txt")).text).toBe("Smlouva o dílo");
  });
});
