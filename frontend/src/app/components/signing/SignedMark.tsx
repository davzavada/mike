import { Award, Stamp } from "lucide-react";
import { signedLabel } from "@/app/lib/signedLabel";
import { cn } from "@/app/lib/utils";

/**
 * The seal beside a file's name when the file carries an electronic
 * signature, or a stamp when it carries a document timestamp alone. Renders
 * nothing for a file with neither.
 */
export function SignedMark({
    signatureCount,
    timestampCount,
    className,
}: {
    signatureCount: number | null | undefined;
    timestampCount: number | null | undefined;
    className?: string;
}) {
    const label = signedLabel(signatureCount, timestampCount);
    if (!label) return null;
    const Icon = (signatureCount ?? 0) > 0 ? Award : Stamp;
    return (
        <span
            role="img"
            aria-label={label}
            title={label}
            className={cn("inline-flex shrink-0 text-blue-600", className)}
        >
            <Icon aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
        </span>
    );
}
