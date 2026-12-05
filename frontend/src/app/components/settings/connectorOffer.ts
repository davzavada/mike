/**
 * Which built-in connectors this deployment offers under Discover in
 * Settings → Connectors. Fork-only (deploy branch): the self-hosted server
 * offers Google Drive and connectors added through + Custom (Dawmain), not
 * the hosted presets or CourtListener. A connector that is already installed
 * stays under Installed either way, so it can still be switched off or
 * deleted. Gmail and Google Calendar are switched off on the server with
 * GOOGLE_WORKSPACE_DISABLED_PROVIDERS instead.
 */
export const OFFER_PRESET_CONNECTORS = false;
/**
 * Presets offered under Discover even while the hosted ones are off: Dawmain
 * (Czech and EU legal research) is this firm's own research server, and
 * offering it saves pasting its address into + Custom.
 */
export const ALWAYS_OFFERED_PRESETS: ReadonlySet<string> = new Set(["Dawmain"]);
export const OFFER_COURTLISTENER = false;
