// @vitest-environment node
import { describe, expect, it } from "vitest";

import { applyFontPreference } from "./fontPreference";
import { applyInterfaceLanguage } from "./i18n/interfaceLanguage";

// Rendered on the server, where there is no page to change.
describe("without a document", () => {
    it("applies nothing and does not throw", async () => {
        expect(() =>
            applyFontPreference({ reading: "default", interface: "default" } as never),
        ).not.toThrow();
        await expect(applyInterfaceLanguage("cs")).resolves.toBeUndefined();
    });
});
