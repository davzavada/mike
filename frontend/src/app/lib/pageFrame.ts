// Pages that lay out their own panels beside the sidebar (the chats, the
// project agent with its files, the IDE, Signing). Every other page is one
// bordered panel, which the layout draws.
const OWN_PANELS = [
    /^\/assistant(\/|$)/,
    /^\/ide(\/|$)/,
    /^\/signing(\/|$)/,
    /^\/projects\/[^/]+\/assistant\/chat(\/|$)/,
    /^\/projects\/[^/]+\/files\/?$/,
];

/** Whether the layout frames this page as a panel beside the sidebar. */
export function isFramedPage(pathname: string): boolean {
    return !OWN_PANELS.some((pattern) => pattern.test(pathname));
}
