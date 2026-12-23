// Kept apart from PageHeader.tsx so a page can take the title's style
// without depending on the header component itself.

/**
 * The display style of a page's title, shared by a plain title (an `<h1>`
 * passed as the header's children) and the breadcrumbs, so the two are the
 * same size on every page, and the size of the sidebar's workspace name.
 * Below the display headings used for empty states: a page title sits beside
 * the header's controls, and at their size it crowded them.
 */
export const PAGE_HEADER_TITLE_CLASS = "text-sm font-medium";

/**
 * The row a page's title sits in. From md up it is a 44px strip across the
 * top of the page's panel with a line under it. Panel and sidebar start at
 * the same height, so the title sits beside the sidebar's logo text.
 */
export const PAGE_HEADER_ROW_CLASS =
    "min-h-[76px] pb-5 pt-3 md:mb-2 md:min-h-11 md:border-b md:border-border md:py-0";
