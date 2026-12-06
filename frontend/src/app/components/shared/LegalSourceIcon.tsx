import { Gavel, Scale, type LucideIcon } from "lucide-react";
import { ICON_TONES } from "./LineIcon";
import { cn } from "@/app/lib/utils";
import type { LegalSourceIconKind } from "./documentCapabilities";

const ICONS: Record<LegalSourceIconKind, LucideIcon> = {
    case: Gavel,
    legislation: Scale,
};

/** The decorative icon of a legal source, in tabs, title rows and citations. */
export function LegalSourceIcon({
    kind,
    className = "h-3.5 w-3.5 shrink-0",
}: {
    kind: LegalSourceIconKind;
    className?: string;
}) {
    const Icon = ICONS[kind];
    return (
        <Icon
            aria-hidden="true"
            data-icon={kind === "case" ? "case-law" : "legislation"}
            strokeWidth={1.75}
            className={cn(
                className,
                kind === "case" ? ICON_TONES.indigo : ICON_TONES.teal,
            )}
        />
    );
}
