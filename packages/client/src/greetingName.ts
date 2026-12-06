/**
 * The name a greeting uses: the first word of the display name ("David" for
 * "David Závada"), else the part of the email before the @, else "there".
 */
export function greetingName(
    displayName: string | null | undefined,
    email?: string | null,
): string {
    const first = displayName?.trim().split(/\s+/)[0];
    if (first) return first;
    const local = email?.split("@")[0]?.trim();
    return local || "there";
}
