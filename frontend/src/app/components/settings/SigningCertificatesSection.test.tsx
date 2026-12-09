import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
    addSigningCertificate,
    deleteSigningCertificate,
    updateSigningCertificate,
    type SigningCertificate,
} from "@/app/lib/mikeApi";
import { apiError, certificate, mfaError } from "@/app/components/signing/__tests__/signingTestKit";
import { SigningCertificatesSection } from "./SigningCertificatesSection";

vi.mock("@/app/lib/mikeApi", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/app/lib/mikeApi")>()),
    addSigningCertificate: vi.fn(),
    deleteSigningCertificate: vi.fn(),
    updateSigningCertificate: vi.fn(),
}));

vi.mock("@/app/components/popups/MfaVerificationPopup", () => ({
    MfaVerificationPopup: ({ open, onVerified }: { open: boolean; onVerified: () => void }) =>
        open ? <button onClick={onVerified}>Verified</button> : null,
}));

function setup(certificates: SigningCertificate[] = []) {
    const onChange = vi.fn();
    render(<SigningCertificatesSection certificates={certificates} onChange={onChange} />);
    return onChange;
}

function pickFile(file: File) {
    fireEvent.change(screen.getByLabelText("Certificate file"), {
        target: { files: [file] },
    });
}

const P12 = new File([new Uint8Array([0, 1, 2])], "jana.p12", {
    type: "application/x-pkcs12",
});

describe("SigningCertificatesSection", () => {
    beforeEach(() => {
        vi.mocked(addSigningCertificate).mockReset();
        vi.mocked(deleteSigningCertificate).mockReset();
        vi.mocked(updateSigningCertificate).mockReset();
    });

    it("says there is no certificate yet, under the heading search opens", () => {
        setup();

        expect(screen.getByRole("heading", { name: "Certificates" })).toHaveAttribute(
            "id",
            "certificates",
        );
        expect(
            screen.getByText("No certificate yet. Add one to start signing documents."),
        ).toBeInTheDocument();
    });

    it("describes each certificate: holder, issuer, validity and password", () => {
        setup([
            certificate({
                label: "Work",
                subject_organization: "Advokátní kancelář, s.r.o.",
                password_stored: true,
            }),
            certificate({
                id: "22222222-2222-4222-8222-222222222222",
                label: "Old",
                subject_name: "Old",
                qualified: false,
                not_after: "2020-05-06T00:00:00.000Z",
            }),
        ]);

        expect(screen.getByText("Jana Nováková")).toBeInTheDocument();
        expect(screen.getByText("Advokátní kancelář, s.r.o.")).toBeInTheDocument();
        expect(
            screen.getAllByText("Issued by PostSignum Qualified CA 4"),
        ).toHaveLength(2);
        expect(screen.getByText(/^Valid until /)).toBeInTheDocument();
        expect(screen.getByText(/^Expired on /)).toHaveClass("text-red-600");
        expect(screen.getByText("Qualified certificate")).toBeInTheDocument();
        expect(screen.getByText("Not a qualified certificate")).toBeInTheDocument();
        expect(
            screen.getByText("The password is saved, so signing does not ask for it."),
        ).toBeInTheDocument();
        expect(
            screen.getByText("Signing asks for the password every time."),
        ).toBeInTheDocument();
    });

    it("adds a certificate that has no password and offers nothing to save or forget", async () => {
        const added = certificate({ label: "Bez hesla", password_stored: true, has_password: false });
        vi.mocked(addSigningCertificate).mockResolvedValue(added);
        const onChange = setup();

        fireEvent.click(screen.getByRole("button", { name: "Add certificate" }));
        const dialog = screen.getByRole("dialog");
        expect(
            within(dialog).getByText("Leave it empty if the certificate has none."),
        ).toBeInTheDocument();
        pickFile(P12);
        fireEvent.click(within(dialog).getByRole("button", { name: "Add certificate" }));

        await waitFor(() =>
            expect(addSigningCertificate).toHaveBeenCalledWith({
                fileBase64: "AAEC",
                password: "",
                label: null,
                rememberPassword: false,
            }),
        );
        await waitFor(() => expect(onChange).toHaveBeenCalledWith([added]));
    });

    it("says a certificate has no password instead of offering to save or forget one", () => {
        setup([certificate({ label: "Bez hesla", password_stored: true, has_password: false })]);

        expect(screen.getByText("This certificate has no password.")).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "Forget the password of Bez hesla" }),
        ).not.toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: "Save the password of Bez hesla" }),
        ).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Remove Bez hesla" })).toBeInTheDocument();
    });

    it("uploads the file with its password and adds the certificate to the list", async () => {
        const added = certificate({ password_stored: true });
        vi.mocked(addSigningCertificate).mockResolvedValue(added);
        const onChange = setup();

        fireEvent.click(screen.getByRole("button", { name: "Add certificate" }));
        const dialog = screen.getByRole("dialog");
        const add = within(dialog).getByRole("button", { name: "Add certificate" });
        expect(add).toBeDisabled();

        pickFile(P12);
        expect(within(dialog).getByText("jana.p12")).toBeInTheDocument();
        fireEvent.change(within(dialog).getByLabelText("Certificate password"), {
            target: { value: "heslo" },
        });
        fireEvent.change(within(dialog).getByLabelText("Name (optional)"), {
            target: { value: " Work " },
        });
        fireEvent.click(
            within(dialog).getByRole("switch", { name: "Remember the password" }),
        );
        fireEvent.click(add);

        await waitFor(() =>
            expect(addSigningCertificate).toHaveBeenCalledWith({
                fileBase64: "AAEC",
                password: "heslo",
                label: "Work",
                rememberPassword: true,
            }),
        );
        await waitFor(() => expect(onChange).toHaveBeenCalledWith([added]));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("refuses a file too large to be a certificate without sending it", () => {
        setup();
        fireEvent.click(screen.getByRole("button", { name: "Add certificate" }));

        pickFile(new File([new Uint8Array(100 * 1024 + 1)], "big.pfx"));

        expect(screen.getByRole("alert")).toHaveTextContent("at most 100 KB");
        expect(
            within(screen.getByRole("dialog")).getByRole("button", {
                name: "Add certificate",
            }),
        ).toBeDisabled();
    });

    it("shows the server's reason when the password is wrong, and keeps the form", async () => {
        vi.mocked(addSigningCertificate).mockRejectedValue(
            apiError("The certificate password is not correct."),
        );
        const onChange = setup();
        fireEvent.click(screen.getByRole("button", { name: "Add certificate" }));
        pickFile(P12);
        fireEvent.click(
            within(screen.getByRole("dialog")).getByRole("button", {
                name: "Add certificate",
            }),
        );

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The certificate password is not correct.",
        );
        expect(screen.getByRole("dialog")).toBeInTheDocument();
        expect(onChange).not.toHaveBeenCalled();
    });

    it("uploads again after the second factor was asked for", async () => {
        const added = certificate();
        vi.mocked(addSigningCertificate)
            .mockRejectedValueOnce(mfaError())
            .mockResolvedValueOnce(added);
        const onChange = setup();
        fireEvent.click(screen.getByRole("button", { name: "Add certificate" }));
        pickFile(P12);
        fireEvent.click(
            within(screen.getByRole("dialog")).getByRole("button", {
                name: "Add certificate",
            }),
        );

        fireEvent.click(await screen.findByRole("button", { name: "Verified" }));

        await waitFor(() => expect(onChange).toHaveBeenCalledWith([added]));
        expect(addSigningCertificate).toHaveBeenCalledTimes(2);
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("saves the password of a certificate that asks for it", async () => {
        const current = certificate();
        const saved = { ...current, password_stored: true };
        vi.mocked(updateSigningCertificate).mockResolvedValue(saved);
        const onChange = setup([current]);

        fireEvent.click(
            screen.getByRole("button", { name: "Save the password of Jana Nováková" }),
        );
        const dialog = screen.getByRole("dialog");
        const save = within(dialog).getByRole("button", { name: "Save password" });
        expect(save).toBeDisabled();
        fireEvent.change(within(dialog).getByLabelText("Certificate password"), {
            target: { value: "heslo" },
        });
        fireEvent.click(save);

        await waitFor(() => expect(onChange).toHaveBeenCalledWith([saved]));
        expect(updateSigningCertificate).toHaveBeenCalledWith(current.id, {
            password: "heslo",
        });
    });

    it("keeps the password dialog open when the password does not open the file", async () => {
        vi.mocked(updateSigningCertificate).mockRejectedValue(
            apiError("The certificate password is not correct."),
        );
        setup([certificate()]);
        fireEvent.click(
            screen.getByRole("button", { name: "Save the password of Jana Nováková" }),
        );
        const dialog = screen.getByRole("dialog");
        fireEvent.change(within(dialog).getByLabelText("Certificate password"), {
            target: { value: "wrong" },
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "Save password" }));

        expect(await within(dialog).findByRole("alert")).toHaveTextContent(
            "The certificate password is not correct.",
        );
    });

    it("forgets a saved password", async () => {
        const current = certificate({ password_stored: true });
        const forgotten = { ...current, password_stored: false };
        vi.mocked(updateSigningCertificate).mockResolvedValue(forgotten);
        const onChange = setup([current]);

        fireEvent.click(
            screen.getByRole("button", { name: "Forget the password of Jana Nováková" }),
        );

        await waitFor(() => expect(onChange).toHaveBeenCalledWith([forgotten]));
        expect(updateSigningCertificate).toHaveBeenCalledWith(current.id, {
            password: null,
        });
    });

    it("says so when the password could not be forgotten", async () => {
        vi.mocked(updateSigningCertificate).mockRejectedValue(new Error("offline"));
        setup([certificate({ password_stored: true })]);

        fireEvent.click(
            screen.getByRole("button", { name: "Forget the password of Jana Nováková" }),
        );

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The password could not be removed. Try again.",
        );
    });

    it("removes a certificate only after it is confirmed", async () => {
        vi.mocked(deleteSigningCertificate).mockResolvedValue(undefined);
        const current = certificate();
        const onChange = setup([current]);

        fireEvent.click(screen.getByRole("button", { name: "Remove Jana Nováková" }));
        expect(deleteSigningCertificate).not.toHaveBeenCalled();
        expect(screen.getByText("Remove this certificate?")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "Remove" }));

        await waitFor(() => expect(onChange).toHaveBeenCalledWith([]));
        expect(deleteSigningCertificate).toHaveBeenCalledWith(current.id);
    });

    it("keeps the certificate listed when removing it fails", async () => {
        vi.mocked(deleteSigningCertificate).mockRejectedValue(new Error("offline"));
        const onChange = setup([certificate()]);

        fireEvent.click(screen.getByRole("button", { name: "Remove Jana Nováková" }));
        fireEvent.click(screen.getByRole("button", { name: "Remove" }));

        expect(await screen.findByRole("alert")).toHaveTextContent(
            "The certificate could not be removed. Try again.",
        );
        expect(onChange).not.toHaveBeenCalled();
    });
});
