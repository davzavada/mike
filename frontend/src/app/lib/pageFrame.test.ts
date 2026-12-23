import { describe, expect, it } from "vitest";
import { isFramedPage } from "./pageFrame";

describe("isFramedPage", () => {
    it.each([
        "/projects",
        "/projects/p1",
        "/projects/p1/folders/f1",
        "/projects/p1/assistant",
        "/projects/p1/tabular-reviews/r1",
        "/library/files",
        "/settings/account",
        "/organizations/o1/settings/members",
    ])("frames %s", (pathname) => {
        expect(isFramedPage(pathname)).toBe(true);
    });

    it.each([
        "/assistant",
        "/assistant/chat/c1",
        "/projects/p1/assistant/chat",
        "/projects/p1/assistant/chat/c1",
        "/projects/p1/files",
        "/ide",
        "/signing",
    ])("leaves %s to its own panels", (pathname) => {
        expect(isFramedPage(pathname)).toBe(false);
    });
});
