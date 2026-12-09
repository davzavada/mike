import { describe, expect, it } from "vitest";

import { signedLabel } from "./signedLabel";

describe("signedLabel", () => {
    it("says nothing for a file without signatures, or one never checked", () => {
        expect(signedLabel(0, 0)).toBeNull();
        expect(signedLabel(null, null)).toBeNull();
        expect(signedLabel(undefined, undefined)).toBeNull();
    });

    it("names one signature, with and without a document timestamp", () => {
        expect(signedLabel(1, 0)).toBe(
            "Electronically signed. Validity is not checked here.",
        );
        expect(signedLabel(1, 2)).toBe(
            "Electronically signed and timestamped. Validity is not checked here.",
        );
    });

    it("counts several signatures", () => {
        expect(signedLabel(3, 0)).toBe(
            "Electronically signed 3 times. Validity is not checked here.",
        );
        expect(signedLabel(2, 1)).toBe(
            "Electronically signed 2 times and timestamped. Validity is not checked here.",
        );
    });

    it("tells a timestamp alone from a signature", () => {
        expect(signedLabel(0, 1)).toBe(
            "Timestamped, without a signature. Validity is not checked here.",
        );
        expect(signedLabel(undefined, 1)).toBe(
            "Timestamped, without a signature. Validity is not checked here.",
        );
    });
});
