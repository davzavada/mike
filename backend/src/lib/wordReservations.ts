// Which documents desktop Word holds right now.
//
// Opening a document in Word reserves it (document_word_sessions, written by
// modules/word-editing). Until Word closes it, or somebody cancels the
// reservation, every other write that would change or delete the document is
// refused, and the file lists show who has it.

import { selectInBatches } from "./batchedQuery";
import { log } from "./log";
import { safeError } from "./safeError";
import type { Db } from "./supabase";
import { loadCreatorProfiles, profileAttributionName } from "./userLookup";

export const DOCUMENT_IN_WORD =
    "This document is open in Word. Close it there or cancel the reservation, then try again.";

/** Deleting several documents at once, one of which Word holds. */
export const SELECTION_HAS_DOCUMENT_IN_WORD =
    "One of these documents is open in Word. Close it there or cancel the reservation, then delete again.";

export type WordReservation = {
    session_id: string;
    document_id: string;
    user_id: string;
    since: string;
};

/** What the lists carry about a reserved document. */
export type WordSessionInfo = {
    user_id: string;
    user_name: string | null;
    since: string;
};

/** The live reservations among these documents, by document id. */
export async function loadWordReservations(
    db: Db,
    documentIds: Iterable<string | null | undefined>,
): Promise<Map<string, WordReservation>> {
    const rows = await selectInBatches<{
        id: string;
        document_id: string;
        user_id: string;
        locked_at: string | null;
        lock_expires_at: string;
    }>("word reservations", documentIds, (batch) =>
        db
            .from("document_word_sessions")
            .select("id, document_id, user_id, locked_at, lock_expires_at")
            .in("document_id", batch)
            .gt("lock_expires_at", new Date().toISOString()),
    );
    return new Map(
        rows.map((row) => [
            row.document_id,
            {
                session_id: row.id,
                document_id: row.document_id,
                user_id: row.user_id,
                since: row.locked_at ?? row.lock_expires_at,
            },
        ]),
    );
}

/**
 * Does Word hold any of these documents? Guards ask this before a write, so
 * a failed lookup throws instead of answering no.
 */
export async function reservedInWord(
    db: Db,
    documentIds: Iterable<string | null | undefined>,
): Promise<boolean> {
    return (await loadWordReservations(db, documentIds)).size > 0;
}

/**
 * Attach `word_session` to rows of a list. It is only a mark there, the
 * guards do not rely on it, so a failed lookup leaves the list without it.
 */
export async function attachWordSessions<
    T extends { id: string; word_session?: WordSessionInfo | null },
>(db: Db, docs: T[]): Promise<T[]> {
    let held = new Map<string, WordReservation>();
    try {
        held = await loadWordReservations(db, docs.map((doc) => doc.id));
    } catch (error) {
        log.warn("word-editing", "failed to load reservations", safeError(error));
    }
    const people = held.size
        ? await loadCreatorProfiles(db, [...held.values()])
        : new Map();
    for (const doc of docs) {
        const reservation = held.get(doc.id);
        doc.word_session = reservation
            ? {
                  user_id: reservation.user_id,
                  user_name:
                      profileAttributionName(people.get(reservation.user_id), "") || null,
                  since: reservation.since,
              }
            : null;
    }
    return docs;
}
