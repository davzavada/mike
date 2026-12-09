import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Disclosure } from "./disclosure";

describe("Disclosure", () => {
    it("keeps its content out of the page until it is opened, and closes again", () => {
        render(
            <Disclosure label="Advanced" className="outer" contentClassName="inner">
                <p>Rarely changed</p>
            </Disclosure>,
        );
        const toggle = screen.getByRole("button", { name: "Advanced" });

        expect(toggle).toHaveAttribute("aria-expanded", "false");
        expect(toggle).not.toHaveAttribute("aria-controls");
        expect(screen.queryByText("Rarely changed")).not.toBeInTheDocument();

        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute("aria-expanded", "true");
        const content = screen.getByText("Rarely changed").parentElement!;
        expect(content).toHaveAttribute("id", toggle.getAttribute("aria-controls"));
        expect(content).toHaveClass("mt-3", "inner");
        expect(toggle.parentElement).toHaveClass("outer");

        fireEvent.click(toggle);
        expect(screen.queryByText("Rarely changed")).not.toBeInTheDocument();
    });

    it("follows its owner when the owner holds the state", () => {
        const seen: boolean[] = [];
        const { rerender } = render(
            <Disclosure label="Advanced" open={false} onOpenChange={(open) => seen.push(open)}>
                <p>Owned</p>
            </Disclosure>,
        );

        fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
        expect(seen).toEqual([true]);
        // Nothing opens until the owner says so.
        expect(screen.queryByText("Owned")).not.toBeInTheDocument();

        rerender(
            <Disclosure label="Advanced" open onOpenChange={(open) => seen.push(open)}>
                <p>Owned</p>
            </Disclosure>,
        );
        expect(screen.getByText("Owned")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
        expect(seen).toEqual([true, false]);
    });

    it("can start open", () => {
        render(
            <Disclosure label="Advanced" defaultOpen>
                <p>Shown at once</p>
            </Disclosure>,
        );

        expect(screen.getByText("Shown at once")).toBeInTheDocument();
    });
});
