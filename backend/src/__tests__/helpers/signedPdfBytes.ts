/**
 * Bytes shaped like a PDF that was signed once per given /SubFilter, each as
 * an incremental update the way real signers write them: a signature
 * dictionary whose /ByteRange covers the file up to that point, around the
 * hex signature value. Not a readable PDF; enough for code that looks for
 * signatures in the raw bytes.
 */
export function signedPdfBytes(
  subFilters: string[],
  { subFilterFirst = true }: { subFilterFirst?: boolean } = {},
): Buffer {
  let file = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n", "latin1");
  subFilters.forEach((subFilter, index) => {
    const pad = (value: number) => String(value).padStart(10, "0");
    const value = `<${"ab".repeat(64)}>`;
    const build = (range: string) => {
      const entries = subFilterFirst
        ? `/Type /Sig /SubFilter /${subFilter} /ByteRange ${range} /Contents ${value}`
        : `/Type /Sig /ByteRange ${range} /Contents ${value} /SubFilter /${subFilter}`;
      return `${index + 2} 0 obj\n<< ${entries} >>\nendobj\n%%EOF\n`;
    };
    const draft = build(`[${pad(0)} ${pad(0)} ${pad(0)} ${pad(0)}]`);
    const valueStart = file.length + draft.indexOf(value);
    const valueEnd = valueStart + value.length;
    const total = file.length + draft.length;
    file = Buffer.concat([
      file,
      Buffer.from(
        build(`[${pad(0)} ${pad(valueStart)} ${pad(valueEnd)} ${pad(total - valueEnd)}]`),
        "latin1",
      ),
    ]);
  });
  return file;
}
