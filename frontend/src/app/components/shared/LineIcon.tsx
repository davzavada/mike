import type { LucideIcon, LucideProps } from "lucide-react";
import { cn } from "@/app/lib/utils";

export type LineIconProps = Omit<LucideProps, "ref">;

/**
 * A decorative single-colour lucide icon in the app's muted tone, the shadcn
 * way of drawing feature and section icons. `name` is written to
 * `data-icon` (what the icon stands for, e.g. "chat-complete"); `tone`
 * replaces the muted colour (a status green, for instance).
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
                className={cn(
                    "shrink-0",
                    tone ?? "text-muted-foreground",
                    className,
                )}
            />
        );
    }
    return LineIcon;
}
