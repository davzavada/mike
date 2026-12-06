import type { LucideIcon, LucideProps } from "lucide-react";
import { cn } from "@/app/lib/utils";

export type LineIconProps = Omit<LucideProps, "ref">;

/**
 * The accent each kind of thing is drawn in: soft enough to sit beside text,
 * distinct enough to tell a chat from a review or a playbook at a glance.
 */
export const ICON_TONES = {
    blue: "text-blue-500 dark:text-blue-400",
    violet: "text-violet-500 dark:text-violet-400",
    amber: "text-amber-500 dark:text-amber-400",
    emerald: "text-emerald-600 dark:text-emerald-400",
    teal: "text-teal-600 dark:text-teal-400",
    orange: "text-orange-500 dark:text-orange-400",
    rose: "text-rose-500 dark:text-rose-400",
    sky: "text-sky-500 dark:text-sky-400",
    indigo: "text-indigo-500 dark:text-indigo-400",
    pink: "text-pink-500 dark:text-pink-400",
    slate: "text-slate-500 dark:text-slate-400",
} as const;

/**
 * A decorative single-colour lucide icon, the shadcn way of drawing feature
 * and section icons. `name` is written to `data-icon` (what the icon stands
 * for, e.g. "chat-complete"). `tone` is its accent colour and wins over a
 * colour the caller passes, so a kind of thing keeps its colour everywhere;
 * without one the icon is muted and the caller may recolour it.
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
                    tone
                        ? cn("shrink-0", className, tone)
                        : cn("shrink-0", "text-muted-foreground", className)
                }
            />
        );
    }
    return LineIcon;
}
