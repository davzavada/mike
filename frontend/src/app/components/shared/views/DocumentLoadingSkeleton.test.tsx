import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
    DocumentLoadingSkeleton,
    SpreadsheetLoadingSkeleton,
} from "./DocumentLoadingSkeleton";

describe("DocumentLoadingSkeleton", () => {
    it("announces the wait once and hides its lines from assistive technology", () => {
        render(<DocumentLoadingSkeleton />);
        const status = screen.getByRole("status", { name: "Loading document" });
        expect(status.firstElementChild).toHaveAttribute("aria-hidden", "true");
        expect(status.firstElementChild).toHaveClass("bg-white", "shadow-sm");
    });

    it("draws only the lines when the text sits directly on the panel", () => {
        render(<DocumentLoadingSkeleton sheet={false} />);
        const lines = screen.getByRole("status", { name: "Loading document" })
            .firstElementChild!;
        expect(lines).not.toHaveClass("bg-white");
        expect(lines.children.length).toBeGreaterThan(5);
    });
});

describe("SpreadsheetLoadingSkeleton", () => {
    it("announces the wait and keeps the header row empty", () => {
        render(<SpreadsheetLoadingSkeleton />);
        const grid = screen.getByRole("status", { name: "Loading document" })
            .firstElementChild!;
        expect(grid).toHaveAttribute("aria-hidden", "true");
        expect(grid.firstElementChild!.querySelector(".animate-pulse")).toBeNull();
        expect(grid.children[1].querySelector(".animate-pulse")).not.toBeNull();
    });
});
