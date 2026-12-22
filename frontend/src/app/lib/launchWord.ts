/**
 * Hand a document to desktop Word through its address scheme: "ofe" opens the
 * file for editing, "ofv" to read only, and "u" is where it lives. The page
 * itself stays where it is.
 */
export function launchWord({ url, editable }: { url: string; editable: boolean }): void {
    window.location.assign(`ms-word:${editable ? "ofe" : "ofv"}|u|${url}`);
}
