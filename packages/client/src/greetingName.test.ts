import { describe, expect, it } from "vitest";
import { greetingName } from "./greetingName";

describe("greetingName", () => {
    it("greets by the first word of the display name", () => {
        expect(greetingName("David Závada")).toBe("David");
        expect(greetingName("  Jana   Nováková ")).toBe("Jana");
    });

    it("falls back to the email's local part, then to 'there'", () => {
        expect(greetingName("", "david@example.com")).toBe("david");
        expect(greetingName(null, null)).toBe("there");
        expect(greetingName("   ")).toBe("there");
    });
});
