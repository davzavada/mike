import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MikeApiError } from "@/app/lib/mikeApi";
import { useMfaRetry } from "./useMfaRetry";

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: ({
        open,
        onCancel,
        onVerified,
    }: {
        open: boolean;
        onCancel: () => void;
        onVerified: () => void;
    }) =>
        open ? (
            <div role="dialog" aria-label="Verify">
                <button onClick={onVerified}>Verified</button>
                <button onClick={onCancel}>Cancel</button>
            </div>
        ) : null,
}));

const mfaRequired = new MikeApiError({
    message: "Verify first.",
    status: 403,
    code: "mfa_verification_required",
});

function Harness({ error, again }: { error: unknown; again: () => void }) {
    const mfa = useMfaRetry();
    return (
        <>
            <button
                onClick={() => {
                    document.title = String(mfa.intercept(error, again));
                }}
            >
                Fail
            </button>
            {mfa.popup}
        </>
    );
}

describe("useMfaRetry", () => {
    it("leaves any other failure to the caller", () => {
        const again = vi.fn();
        render(<Harness error={new Error("boom")} again={again} />);

        fireEvent.click(screen.getByRole("button", { name: "Fail" }));

        expect(document.title).toBe("false");
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(again).not.toHaveBeenCalled();
    });

    it("asks for the second factor and then runs the action again", () => {
        const again = vi.fn();
        render(<Harness error={mfaRequired} again={again} />);

        fireEvent.click(screen.getByRole("button", { name: "Fail" }));
        expect(document.title).toBe("true");
        expect(again).not.toHaveBeenCalled();

        act(() => {
            fireEvent.click(screen.getByRole("button", { name: "Verified" }));
        });
        expect(again).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("drops the action when the person cancels", () => {
        const again = vi.fn();
        render(<Harness error={mfaRequired} again={again} />);

        fireEvent.click(screen.getByRole("button", { name: "Fail" }));
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

        expect(again).not.toHaveBeenCalled();
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
});
