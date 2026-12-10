import type { SVGProps } from "react";
import { cn } from "@/app/lib/utils";
import { projectColor, type ProjectColorId } from "@/app/lib/projectColors";

// Folder and project icons in Legora's manner: a filled light-blue folder for
// the folders inside a project, and a small tan binder for a project itself.
// The names are kept from the earlier illustrated set, and `data-icon` says
// which one is drawn.

type IconProps = Omit<SVGProps<SVGSVGElement>, "ref" | "color"> & {
    open?: boolean;
    /** A project's binder in one of the colours a person can give it. */
    color?: ProjectColorId;
};

function FolderShape({
    name,
    open,
    className,
    ...props
}: IconProps & { name: string }) {
    return (
        <svg
            viewBox="0 0 20 16"
            aria-hidden="true"
            data-icon={name}
            {...props}
            className={cn("shrink-0", className)}
        >
            <path
                d="M1 2.6C1 1.7 1.7 1 2.6 1h4.6c.5 0 .9.2 1.2.5l1.1 1.2c.3.3.7.5 1.2.5h6.7c.9 0 1.6.7 1.6 1.6V5H1V2.6Z"
                fill="#2f9fe0"
            />
            <path
                d={
                    open
                        ? "M2.4 5.2h16.8l-1.6 8.3c-.1.8-.8 1.5-1.6 1.5H2.6C1.7 15 1 14.3 1 13.4V6.6c0-.8.6-1.4 1.4-1.4Z"
                        : "M1 5.6C1 4.7 1.7 4 2.6 4h14.8c.9 0 1.6.7 1.6 1.6v7.8c0 .9-.7 1.6-1.6 1.6H2.6C1.7 15 1 14.3 1 13.4V5.6Z"
                }
                fill="#4cc0f2"
            />
        </svg>
    );
}

function BinderShape({
    name,
    className,
    color,
    ...props
}: IconProps & { name: string }) {
    const { fill, stroke } = projectColor(color);
    return (
        <svg
            viewBox="0 0 16 16"
            aria-hidden="true"
            data-icon={name}
            {...props}
            className={cn("shrink-0", className)}
        >
            <rect x="2" y="1.5" width="12" height="13" rx="2" fill={fill} />
            <rect
                x="2.5"
                y="2"
                width="11"
                height="12"
                rx="1.5"
                fill="none"
                stroke={stroke}
            />
            <path d="M5.5 2v12" stroke={stroke} />
        </svg>
    );
}

export function ClosedProjectSvgIcon(props: IconProps) {
    return <BinderShape name="project-closed" {...props} />;
}
export function OpenProjectSvgIcon(props: IconProps) {
    return <BinderShape name="project-opened" {...props} />;
}
export function ClosedFolderSvgIcon(props: IconProps) {
    return <FolderShape name="folder-closed" {...props} open={false} />;
}

export function SubfolderSvgIcon({ open = false, ...props }: IconProps) {
    return (
        <FolderShape
            name={open ? "folder-open" : "folder-closed"}
            open={open}
            {...props}
        />
    );
}

export function ProjectSvgIcon({ open = false, ...props }: IconProps) {
    return open ? (
        <OpenProjectSvgIcon {...props} />
    ) : (
        <ClosedProjectSvgIcon {...props} />
    );
}
