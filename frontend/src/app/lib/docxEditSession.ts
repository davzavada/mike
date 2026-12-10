"use client";

import { useSyncExternalStore } from "react";

/**
 * The version this page's editor created for a document, and the version it
 * grew from. The first edit of a version is saved as a new version so the file
 * as it was stays in the history; later saves go into that new version. A
 * reload starts over: the next edit keeps another copy.
 */
export interface DocxEditSession {
    base: string;
    version: string;
    versionNumber: number | null;
}

const sessions = new Map<string, DocxEditSession>();
const listeners = new Set<() => void>();

function emit() {
    for (const listener of Array.from(listeners)) listener();
}

export function docxEditSession(documentId: string): DocxEditSession | null {
    return sessions.get(documentId) ?? null;
}

export function startDocxEditSession(
    documentId: string,
    session: DocxEditSession,
): void {
    sessions.set(documentId, session);
    emit();
}

/** Choosing a version by hand ends the session, so the version it grew from can be opened again. */
export function endDocxEditSession(documentId: string): void {
    if (sessions.delete(documentId)) emit();
}

export function subscribeDocxEditSessions(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/**
 * A host that still names the version an edit grew from gets the session's
 * version, so a tab pinned to that version keeps showing what was typed.
 */
export function useDocxEditSession(
    documentId: string,
    versionId: string | null,
): DocxEditSession | null {
    const session = useSyncExternalStore(
        subscribeDocxEditSessions,
        () => sessions.get(documentId) ?? null,
        () => null,
    );
    return session && versionId === session.base ? session : null;
}
