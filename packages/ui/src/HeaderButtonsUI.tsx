import {
    Children,
    isValidElement,
    type ButtonHTMLAttributes,
    type ComponentProps,
    type ReactNode,
    type Ref,
} from "react";
import {
    LIQUID_GLASS_HOVER_CLASS,
    LIQUID_GLASS_PRESSED_CLASS,
} from "./LiquidGlassUI";

/**
 * A row of header buttons. Each button is its own shadcn-style outline
 * button, so the row itself draws nothing; a caller that floats it over
 * scrolling content may still add a `backdrop-blur-*`.
 */
export function HeaderButtonsUI({
    className = "",
    ...props
}: ComponentProps<"div">) {
    return (
        <div
            className={`flex shrink-0 items-center gap-1.5 ${className}`}
            {...props}
        />
    );
}

export type HeaderButtonUIProps = Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "className"
> & {
    children?: ReactNode;
    className?: string;
    iconOnly?: boolean;
    /** Passed through to the button (React 19 passes refs as props). */
    ref?: Ref<HTMLButtonElement>;
};

export function headerButtonClassName({
    iconOnly = false,
    collapsesToIcon = false,
    disabled = false,
    className = "",
}: {
    iconOnly?: boolean;
    /** Round, showing only its icon, below md; labelled from md up. */
    collapsesToIcon?: boolean;
    disabled?: boolean;
    className?: string;
} = {}) {
    return [
        // shadcn `Button` variant="outline" size="sm".
        "flex h-8 items-center justify-center rounded-full border border-border bg-card text-sm font-medium shadow-xs transition-colors disabled:cursor-default disabled:text-gray-300 disabled:hover:bg-card disabled:hover:text-gray-300 [&_svg]:shrink-0",
        LIQUID_GLASS_HOVER_CLASS,
        LIQUID_GLASS_PRESSED_CLASS,
        iconOnly
            ? "w-8"
            : collapsesToIcon
              ? "w-8 gap-1.5 px-0 md:w-auto md:px-3"
              : "gap-1.5 px-3",
        disabled ? "cursor-default" : "cursor-pointer",
        "text-foreground",
        className,
    ]
        .filter(Boolean)
        .join(" ");
}

/**
 * A header button. One with both an icon and a text label shows only its
 * icon on a small screen, where page actions share the top bar with the
 * sidebar toggle; the label stays as its accessible name. A button with only
 * text keeps it at every size, since it would have nothing left to show.
 */
export function HeaderButtonUI({
    children,
    className,
    iconOnly = false,
    disabled,
    type = "button",
    ...props
}: HeaderButtonUIProps) {
    const parts = Children.toArray(children);
    const isText = (part: unknown) =>
        typeof part === "string" || typeof part === "number";
    const collapsesToIcon =
        !iconOnly && parts.some(isText) && parts.some(isValidElement);
    return (
        <button
            type={type}
            disabled={disabled}
            className={headerButtonClassName({
                iconOnly,
                collapsesToIcon,
                disabled,
                className,
            })}
            {...props}
        >
            {collapsesToIcon
                ? parts.map((part, index) =>
                      isText(part) ? (
                          <span key={index} className="sr-only md:not-sr-only">
                              {part}
                          </span>
                      ) : (
                          part
                      ),
                  )
                : children}
        </button>
    );
}
