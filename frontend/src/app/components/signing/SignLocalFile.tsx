"use client";

import { useRef, useState, type DragEvent } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Signature } from "lucide-react";
import { PillButtonUI, pillButtonUIClassName } from "@mike/ui";
import { EmptyState } from "@/app/components/ui/empty-state";
import { LIQUID_GLASS_FLAT_CLASS } from "@/app/components/ui/liquid-surface";
import { showToast } from "@/app/components/ui/toast";
import { downloadBlob } from "@/app/lib/downloadDocument";
import { MAX_UNSAVED_PDF_BYTES } from "@/app/lib/mikeApi";
import { cn } from "@/app/lib/utils";
import type { SignedFile } from "./SignDocumentModal";
import { signedFilename } from "./signedFilename";

const SignDocumentModal = dynamic(
    () => import("./SignDocumentModal").then((module) => module.SignDocumentModal),
    { ssr: false },
);

const NOT_A_PDF = "Only a PDF can be signed here. Choose a file that ends in .pdf.";
const TOO_LARGE =
    "This PDF is too large to sign here. Files up to 30 MB can be signed without saving them.";

function isPdf(file: File): boolean {
    return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

/**
 * The Signing page: a PDF from this computer is signed with the person's
 * certificate and downloaded again. It is sent to the server for the
 * signature and comes straight back; Mike stores neither file.
 */
export function SignLocalFile() {
    const input = useRef<HTMLInputElement>(null);
    // Each choice gets its own dialog, so nothing of the last file lingers.
    const [chosen, setChosen] = useState<{ file: File; key: number } | null>(null);
    const [dragOver, setDragOver] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // The last result stays at hand: a browser may hold back a download it
    // did not see a click for.
    const [last, setLast] = useState<{ blob: Blob; filename: string } | null>(null);

    function choose(file: File | null | undefined) {
        if (!file) return;
        if (!isPdf(file)) return setRefusal(NOT_A_PDF);
        if (file.size > MAX_UNSAVED_PDF_BYTES) return setRefusal(TOO_LARGE);
        setRefusal(null);
        setLast(null);
        setChosen((current) => ({ file, key: (current?.key ?? 0) + 1 }));
    }

    function finished(file: File, result: SignedFile) {
        const filename = signedFilename(file.name, result.kind, result.language);
        downloadBlob(result.blob, filename);
        setLast({ blob: result.blob, filename });
        showToast({
            tone: "success",
            message:
                result.kind === "sign"
                    ? "The signed PDF was downloaded."
                    : "The timestamped PDF was downloaded.",
        });
    }

    const hasFiles = (event: DragEvent) =>
        Array.from(event.dataTransfer.types).includes("Files");

    return (
        <div className="flex h-full min-h-0">
            <div
                data-testid="sign-local-file"
                data-drag-over={dragOver || undefined}
                className={cn(
                    "relative my-2 ml-2 mr-3 flex min-h-0 flex-1 items-center justify-center rounded-2xl px-8 pb-[76px] md:my-3",
                    LIQUID_GLASS_FLAT_CLASS,
                    dragOver && "ring-2 ring-inset ring-blue-500/40",
                )}
                onDragOver={(event) => {
                    if (!hasFiles(event)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                    setDragOver(true);
                }}
                onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                        setDragOver(false);
                }}
                onDrop={(event) => {
                    if (!hasFiles(event)) return;
                    event.preventDefault();
                    setDragOver(false);
                    choose(event.dataTransfer.files[0]);
                }}
            >
                <EmptyState
                    className="w-full max-w-md"
                    icon={<Signature />}
                    title="Sign a PDF"
                    description={
                        dragOver
                            ? "Drop the PDF to sign it."
                            : "Choose a PDF from your computer, or drop it here. It is signed and sent straight back to you. Mike does not save it."
                    }
                    action={
                        <div className="flex flex-wrap gap-2">
                            <input
                                ref={input}
                                type="file"
                                accept="application/pdf,.pdf"
                                className="hidden"
                                aria-label="PDF to sign"
                                onChange={(event) => {
                                    choose(event.target.files?.[0]);
                                    event.target.value = "";
                                }}
                            />
                            <PillButtonUI
                                tone="black"
                                size="sm"
                                onClick={() => input.current?.click()}
                            >
                                Choose a PDF
                            </PillButtonUI>
                            <Link
                                href="/settings/signing"
                                className={pillButtonUIClassName({
                                    tone: "white",
                                    size: "sm",
                                })}
                            >
                                Signing settings
                            </Link>
                            {refusal ? (
                                <p
                                    role="alert"
                                    className="w-full basis-full text-sm text-red-600"
                                >
                                    {refusal}
                                </p>
                            ) : null}
                            {last ? (
                                <div
                                    role="status"
                                    className="mt-4 w-full basis-full space-y-2"
                                >
                                    <p className="break-words text-sm text-muted-foreground">
                                        {`${last.filename} was downloaded.`}
                                    </p>
                                    <PillButtonUI
                                        tone="white"
                                        size="sm"
                                        onClick={() =>
                                            downloadBlob(last.blob, last.filename)
                                        }
                                    >
                                        Download again
                                    </PillButtonUI>
                                </div>
                            ) : null}
                        </div>
                    }
                />
            </div>
            {chosen ? (
                <SignDocumentModal
                    key={chosen.key}
                    file={chosen.file}
                    filename={chosen.file.name}
                    onClose={() => setChosen(null)}
                    onSignedFile={(result) => finished(chosen.file, result)}
                />
            ) : null}
        </div>
    );
}
