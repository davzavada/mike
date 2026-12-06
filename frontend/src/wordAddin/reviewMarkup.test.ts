import { describe, expect, it } from "vitest";
import { MAX_ITEMS, REVIEW_MARKUP_HEADER, renderReviewMarkup } from "../../../word-addin/src/taskpane/lib/reviewMarkup";

describe("renderReviewMarkup", () => {
  it("is empty when the document has no markup", () => {
    expect(renderReviewMarkup([], [])).toBe("");
    expect(renderReviewMarkup([{ type: "Added", text: "  " }], [{ content: "" }])).toBe("");
  });

  it("lists tracked changes and comments under a header that forbids quoting them", () => {
    const markup = renderReviewMarkup(
      [
        { type: "Added", author: "Jan Novák", text: "do 30 dnů" },
        { type: "Deleted", author: "Jan Novák", text: "do 14 dnů" },
        { type: "Formatted", author: null, text: "" },
      ],
      [{ author: "Eva", content: "Proč tak dlouho?", anchor: "splatnost", resolved: true }],
    );
    expect(markup).toBe(
      [
        "---",
        REVIEW_MARKUP_HEADER,
        "",
        "## Pending tracked changes",
        '1. Inserted by Jan Novák: "do 30 dnů"',
        '2. Deleted by Jan Novák: "do 14 dnů"',
        "3. Formatting changed",
        "",
        "## Comments",
        '1. Eva on "splatnost": Proč tak dlouho? (resolved)',
      ].join("\n"),
    );
  });

  it("caps long lists and long passages", () => {
    const changes = Array.from({ length: MAX_ITEMS + 5 }, () => ({ type: "Added", text: "x".repeat(1000) }));
    const markup = renderReviewMarkup(changes, []);
    expect(markup).toContain(`…and 5 more.`);
    expect(markup.split("\n").find((l) => l.startsWith("1. "))!.length).toBeLessThan(430);
  });
});
