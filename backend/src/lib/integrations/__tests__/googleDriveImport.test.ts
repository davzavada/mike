import { describe, expect, it } from "vitest";

import { importedDriveFilename } from "../googleDrive";

describe("importedDriveFilename", () => {
  it("adds the stored format's extension once", () => {
    expect(importedDriveFilename("Smlouva o dílo", "docx")).toBe("Smlouva o dílo.docx");
    expect(importedDriveFilename("Rozsudek.PDF", "pdf")).toBe("Rozsudek.pdf");
    expect(importedDriveFilename("Výpočet", "xlsx")).toBe("Výpočet.xlsx");
  });

  it("keeps a path or control character out of the name", () => {
    expect(importedDriveFilename("a/b\\\\c\u0000d", "pdf")).toBe("a b c d.pdf");
    expect(importedDriveFilename("   ", "docx")).toBe("Drive file.docx");
  });
});
