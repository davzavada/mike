import type { LucideIcon, LucideProps } from "lucide-react";
import { cn } from "@/app/lib/utils";

export type LineIconProps = Omit<LucideProps, "ref">;

/**
 * The accent each kind of thing is drawn in: soft enough to sit beside text,
 * distinct enough to tell a chat from a review or a playbook at a glance.
 */
// Legora draws its navigation and list icons in one muted grey, so every
// kind of thing does here too; the keys stay so callers can still say what
// an icon stands for. Status colours (a finished review's green) are passed
// as a tone of their own and are unaffected.
const MUTED_TONE = "text-muted-foreground";
export const ICON_TONES = {
    blue: MUTED_TONE,
    violet: MUTED_TONE,
    amber: MUTED_TONE,
    emerald: MUTED_TONE,
    teal: MUTED_TONE,
    orange: MUTED_TONE,
    rose: MUTED_TONE,
    sky: MUTED_TONE,
    indigo: MUTED_TONE,
    pink: MUTED_TONE,
    slate: MUTED_TONE,
} as const;

/**
 * A decorative single-colour lucide icon, the shadcn way of drawing feature
 * and section icons. `name` is written to `data-icon` (what the icon stands
 * for, e.g. "chat-complete"). A status `tone` (anything but the muted grey)
 * wins over a colour the caller passes; otherwise the icon is muted and the
 * caller may recolour it, e.g. darker when its row is selected.
 */
export function lineIcon(
    Icon: LucideIcon,
    { name, tone }: { name: string; tone?: string },
) {
    function LineIcon({ className, ...props }: LineIconProps) {
        return (
            <Icon
                aria-hidden="true"
                strokeWidth={1.75}
                data-icon={name}
                {...props}
                className={
                    tone && tone !== MUTED_TONE
                        ? cn("shrink-0", className, tone)
                        : cn("shrink-0", MUTED_TONE, className)
                }
            />
        );
    }
    return LineIcon;
}
