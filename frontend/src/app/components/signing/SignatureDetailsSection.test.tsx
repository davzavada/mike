import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
    DocumentSignatureValidation,
    SignatureValidation,
    TimestampValidation,
} from "@/app/lib/mikeApi";

const validate = vi.hoisted(() => vi.fn());
vi.mock("@/app/lib/mikeApi", () => ({
    getDocumentSignatureValidation: validate,
}));

import {
    SignatureDetailsSection,
    signatureReasonText,
    timestampReasonText,
} from "./SignatureDetailsSection";

function timestamp(patch: Partial<TimestampValidation> = {}): TimestampValidation {
    return {
        status: "valid",
        reasons: [],
        time: "2026-12-09T13:05:12.000Z",
        authority_name: "Sectigo Qualified Time Stamping Signer #3",
        authority_organization: "Sectigo (Europe) SL",
        issuer_name: "Sectigo Qualified Time Stamping CA R35",
        qualified: true,
        ...patch,
    };
}

function signature(patch: Partial<SignatureValidation> = {}): SignatureValidation {
    return {
        kind: "signature",
        field_name: "Signature1",
        status: "valid",
        reasons: [],
        signer_name: "JUDr. Eva Nováková",
        signer_organization: "Advokátní kancelář Nováková",
        signed_at: "2026-12-09T13:05:12.000Z",
        time_source: "timestamp",
        level: "qualified",
        seal: false,
        issuer_name: "PostSignum Qualified CA 4",
        issuer_organization: "Česká pošta, s.p.",
        timestamp: timestamp(),
        ...patch,
    };
}

function answer(
    signatures: SignatureValidation[],
    patch: Partial<DocumentSignatureValidation> = {},
): DocumentSignatureValidation {
    return {
        version_id: "version-1",
        signatures,
        modified_after_signing: false,
        ...patch,
    };
}

/** The value beside a label, as the row lays them out. */
function valueOf(scope: HTMLElement, label: string): string {
    const row = within(scope).getByText(label).parentElement as HTMLElement;
    return (row.lastElementChild as HTMLElement).textContent ?? "";
}

beforeEach(() => {
    validate.mockReset();
});

describe("SignatureDetailsSection", () => {
    it("says who signed, of what kind the signature is and who issued it", async () => {
        validate.mockResolvedValue(answer([signature()]));
        render(<SignatureDetailsSection documentId="doc-1" versionId="version-1" />);

        expect(await screen.findByText("Signature Data")).toBeInTheDocument();
        const entry = screen.getByRole("listitem");
        expect(within(entry).getByText("Valid signature")).toBeInTheDocument();
        expect(valueOf(entry, "Signed by")).toBe(
            "JUDr. Eva NovákováAdvokátní kancelář Nováková",
        );
        expect(valueOf(entry, "Signed")).toContain("Time confirmed by the timestamp");
        expect(valueOf(entry, "Type")).toBe("Qualified electronic signature");
        expect(valueOf(entry, "Issued by")).toBe(
            "PostSignum Qualified CA 4Česká pošta, s.p.",
        );
        expect(valueOf(entry, "Timestamp")).toContain("Qualified, valid");
        expect(valueOf(entry, "Timestamp issued by")).toBe(
            "Sectigo Qualified Time Stamping Signer #3Sectigo (Europe) SL",
        );
        expect(screen.getByText("Checked against the EU trusted lists.")).toBeInTheDocument();
        expect(validate).toHaveBeenCalledWith("doc-1", "version-1", expect.any(AbortSignal));
    });

    it("keeps names from certificates out of the translator's reach", async () => {
        validate.mockResolvedValue(answer([signature()]));
        render(<SignatureDetailsSection documentId="doc-1" versionId={null} />);

        const name = await screen.findByText("JUDr. Eva Nováková");
        expect(name).toHaveAttribute("data-no-translate");
        expect(screen.getByText("Česká pošta, s.p.")).toHaveAttribute("data-no-translate");
        expect(screen.getByText("Qualified electronic signature")).not.toHaveAttribute(
            "data-no-translate",
        );
    });

    it("renders nothing for a file nobody signed, and nothing while finding that out", async () => {
        validate.mockResolvedValue(answer([]));
        const { container } = render(
            <SignatureDetailsSection documentId="doc-1" versionId="version-1" />,
        );
        expect(container).toBeEmptyDOMElement();
        await waitFor(() => expect(validate).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
    });

    it("holds its place while a file known to be signed is checked", async () => {
        let finish: (value: DocumentSignatureValidation) => void = () => undefined;
        validate.mockReturnValue(
            new Promise<DocumentSignatureValidation>((resolve) => {
                finish = resolve;
            }),
        );
        render(
            <SignatureDetailsSection
                documentId="doc-1"
                versionId="version-1"
                expectSignatures
            />,
        );

        expect(screen.getByText("Signature Data")).toBeInTheDocument();
        expect(screen.getByRole("status", { name: "Checking signatures" })).toBeInTheDocument();

        finish(answer([signature()]));
        expect(await screen.findByText("Valid signature")).toBeInTheDocument();
        expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });

    it("explains an invalid signature and one that could not be verified", async () => {
        validate.mockResolvedValue(
            answer([
                signature({
                    status: "invalid",
                    reasons: ["content_changed"],
                    level: null,
                    timestamp: null,
                    time_source: "signer",
                }),
                signature({
                    field_name: "Signature2",
                    status: "indeterminate",
                    reasons: ["not_trusted"],
                    level: "advanced",
                    timestamp: timestamp({
                        status: "indeterminate",
                        reasons: ["not_trusted"],
                        qualified: false,
                        authority_name: "Sectigo Public Time Stamping Signer R37",
                    }),
                    time_source: "signer",
                }),
            ]),
        );
        render(<SignatureDetailsSection documentId="doc-1" versionId="version-1" />);

        const [changed, untrusted] = await screen.findAllByRole("listitem").then((items) =>
            // The reasons are list items of their own, inside each entry.
            items.filter((item) => item.parentElement?.parentElement?.tagName !== "LI"),
        );
        expect(within(changed).getByText("Invalid signature")).toBeInTheDocument();
        expect(
            within(changed).getByText("The document was changed after it was signed."),
        ).toBeInTheDocument();
        expect(valueOf(changed, "Type")).toBe("Not determined");
        expect(valueOf(changed, "Timestamp")).toBe("No timestamp");
        expect(valueOf(changed, "Signed")).toContain("Time stated by the signer");
        expect(within(changed).queryByText("Timestamp issued by")).not.toBeInTheDocument();

        expect(
            within(untrusted).getByText("Signature could not be verified"),
        ).toBeInTheDocument();
        expect(valueOf(untrusted, "Type")).toBe("Advanced electronic signature");
        expect(valueOf(untrusted, "Timestamp")).toContain("Could not be verified");
        expect(
            within(untrusted).getByText(
                "The issuer of the certificate is not on the EU trusted lists.",
            ),
        ).toBeInTheDocument();
        expect(
            within(untrusted).getByText(
                "The timestamp authority is not on the EU trusted lists.",
            ),
        ).toBeInTheDocument();
    });

    it("calls a signature made with a certificate for seals a seal", async () => {
        validate.mockResolvedValue(
            answer([
                signature({
                    seal: true,
                    level: "recognized",
                    timestamp: null,
                    signer_name: "Okresní soud v Kolíně",
                    signer_organization: "Okresní soud v Kolíně",
                }),
            ]),
        );
        render(<SignatureDetailsSection documentId="doc-1" versionId="version-1" />);

        expect(await screen.findByText("Valid seal")).toBeInTheDocument();
        expect(screen.getByText("Recognized electronic seal")).toBeInTheDocument();
        // A seal's certificate names the organization twice; once is enough.
        expect(screen.getAllByText("Okresní soud v Kolíně")).toHaveLength(1);
    });

    it("shows a document timestamp as an entry of its own", async () => {
        validate.mockResolvedValue(
            answer(
                [
                    {
                        ...signature({ timestamp: timestamp() }),
                        kind: "timestamp",
                        signer_name: null,
                        signer_organization: null,
                        level: null,
                        issuer_name: null,
                        issuer_organization: null,
                    },
                ],
                { modified_after_signing: true },
            ),
        );
        render(<SignatureDetailsSection documentId="doc-1" versionId="version-1" />);

        const entry = await screen.findByRole("listitem");
        expect(within(entry).getByText("Valid document timestamp")).toBeInTheDocument();
        expect(valueOf(entry, "Type")).toBe("Qualified timestamp");
        expect(valueOf(entry, "Issued by")).toBe(
            "Sectigo Qualified Time Stamping Signer #3Sectigo (Europe) SL",
        );
        expect(within(entry).queryByText("Signed by")).not.toBeInTheDocument();
        expect(
            screen.getByText("Content was added to the file after the last signature."),
        ).toBeInTheDocument();
    });

    it("says the lists were out of reach once, not for the timestamp as well", async () => {
        validate.mockResolvedValue(
            answer([
                signature({
                    status: "indeterminate",
                    reasons: ["lists_unavailable"],
                    level: null,
                    timestamp: timestamp({
                        status: "indeterminate",
                        reasons: ["lists_unavailable"],
                        qualified: false,
                    }),
                }),
            ]),
        );
        render(<SignatureDetailsSection documentId="doc-1" versionId="version-1" />);

        expect(
            await screen.findAllByText(
                "The EU trusted lists could not be loaded. Try again later.",
            ),
        ).toHaveLength(1);
    });

    it("offers another try when a signed file could not be checked", async () => {
        validate.mockRejectedValueOnce(new Error("offline"));
        validate.mockResolvedValue(answer([signature()]));
        render(
            <SignatureDetailsSection
                documentId="doc-1"
                versionId="version-1"
                expectSignatures
            />,
        );

        expect(
            await screen.findByText("The signatures could not be checked."),
        ).toBeInTheDocument();
        await userEvent.click(screen.getByRole("button", { name: "Try again" }));
        expect(await screen.findByText("Valid signature")).toBeInTheDocument();
        expect(validate).toHaveBeenCalledTimes(2);
    });

    it("stays out of the way when an unsigned file could not be checked", async () => {
        validate.mockRejectedValue(new Error("offline"));
        const { container } = render(
            <SignatureDetailsSection documentId="doc-1" versionId="version-1" />,
        );
        await waitFor(() => expect(validate).toHaveBeenCalled());
        expect(container).toBeEmptyDOMElement();
    });

    it("checks again for another version and drops the answer for the one left", async () => {
        validate.mockResolvedValueOnce(answer([signature()]));
        let finish: (value: DocumentSignatureValidation) => void = () => undefined;
        validate.mockReturnValueOnce(
            new Promise<DocumentSignatureValidation>((resolve) => {
                finish = resolve;
            }),
        );
        const { rerender, container } = render(
            <SignatureDetailsSection documentId="doc-1" versionId="version-2" />,
        );
        expect(await screen.findByText("Valid signature")).toBeInTheDocument();
        const firstSignal = validate.mock.calls[0][2] as AbortSignal;

        rerender(<SignatureDetailsSection documentId="doc-1" versionId="version-1" />);
        expect(container).toBeEmptyDOMElement();
        expect(firstSignal.aborted).toBe(true);
        expect(validate).toHaveBeenLastCalledWith(
            "doc-1",
            "version-1",
            expect.any(AbortSignal),
        );

        finish(answer([]));
        await waitFor(() => expect(container).toBeEmptyDOMElement());
    });
});

describe("reason sentences", () => {
    it("tell a proven fault from an open question", () => {
        expect(signatureReasonText("certificate_expired", "invalid")).toBe(
            "The certificate had expired before the document was signed.",
        );
        expect(signatureReasonText("certificate_expired", "indeterminate")).toBe(
            "The certificate has expired, and no timestamp proves the signature is older.",
        );
        expect(signatureReasonText("certificate_revoked", "invalid")).toBe(
            "The certificate had been revoked before the document was signed.",
        );
        expect(signatureReasonText("certificate_revoked", "indeterminate")).toBe(
            "The certificate has been revoked, and no timestamp proves the signature is older.",
        );
    });

    it("exist for every reason", () => {
        const reasons = [
            "content_changed",
            "signature_invalid",
            "unreadable",
            "certificate_revoked",
            "certificate_expired",
            "certificate_not_yet_valid",
            "not_trusted",
            "lists_unavailable",
            "revocation_unknown",
            "revocation_not_kept",
        ] as const;
        for (const reason of reasons) {
            expect(signatureReasonText(reason, "indeterminate")).toMatch(/\.$/);
            expect(timestampReasonText(reason)).toMatch(/\.$/);
        }
    });
});
