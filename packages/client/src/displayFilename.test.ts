import { describe, expect, it } from "vitest";
import { displayFilename } from "./displayFilename";

describe("displayFilename", () => {
    it("leaves off a known document extension", () => {
        expect(displayFilename("Term sheet Asendy.docx")).toBe("Term sheet Asendy");
        expect(displayFilename("Žaloba.PDF")).toBe("Žaloba");
        expect(displayFilename("Rozpočet a harmonogram.xlsx")).toBe("Rozpočet a harmonogram");
    });

    it("keeps names whose ending is not a document type", () => {
        expect(displayFilename("Smlouva v. 2.1")).toBe("Smlouva v. 2.1");
        expect(displayFilename("č. j. 12 Co 34.2026")).toBe("č. j. 12 Co 34.2026");
        expect(displayFilename("README")).toBe("README");
    });

    it("never returns an empty name", () => {
        expect(displayFilename(".docx")).toBe(".docx");
        expect(displayFilename(null)).toBe("");
    });
});
