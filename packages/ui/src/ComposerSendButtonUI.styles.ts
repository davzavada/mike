/**
 * The solid (shadcn `primary`) surface of the composer's send button, without its size
 * or corner radius. Shared so every control that sends something into the
 * chat, on the web and in the Word add-in, is the same button.
 */
export const COMPOSER_SEND_BUTTON_CLASS =
    "relative flex cursor-pointer items-center justify-center border-0 bg-primary text-primary-foreground shadow-xs transition-all duration-150 hover:enabled:bg-primary/90 active:enabled:scale-95 disabled:cursor-default disabled:opacity-60";
