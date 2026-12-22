"use client";

import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type Dispatch,
    type SetStateAction,
} from "react";
import type { Document } from "@/app/components/shared/types";
import { invalidateDocxBytes } from "@/app/hooks/useFetchDocxBytes";
import { launchWord } from "@/app/lib/launchWord";
import {
    cancelWordSession,
    getDocumentStatuses,
    openWordSession,
    type WordEditMode,
} from "@/app/lib/mikeApi";
import { notifyError } from "@/app/lib/userFacingError";

const POLL_MS = 15_000;
/** Word tells the server it closed a moment after its window is gone. */
const SECOND_LOOK_MS = 3_000;
/** How long a document just opened is watched before Word reserves it. */
const OPENING_MS = 3 * 60_000;

const contentOf = (doc: Document) =>
    `${doc.current_version_id ?? ""}:${doc.content_sha256 ?? ""}`;

/** What Word can change about a row. A row's place in a list is not in it. */
function withUpdate(doc: Document, update: Document): Document {
    return {
        ...doc,
        word_session: update.word_session ?? null,
        locked_at: update.locked_at,
        locked_by: update.locked_by,
        current_version_id: update.current_version_id,
        active_version_number: update.active_version_number,
        content_sha256: update.content_sha256,
        filename: update.filename,
        file_type: update.file_type,
        size_bytes: update.size_bytes,
        page_count: update.page_count,
        textless_page_count: update.textless_page_count,
        updated_at: update.updated_at,
    };
}

/**
 * Opening documents in desktop Word, and following what happens to them there:
 * who has them open, and what was saved. Only documents Word holds, or was
 * just handed, are asked about; coming back to the page asks at once.
 */
export function useWordEditing(
    documents: Document[],
    setDocuments: Dispatch<SetStateAction<Document[]>>,
    onContentChanged: (documentId: string) => void,
) {
    const [opening, setOpening] = useState<Record<string, number>>({});
    const documentsRef = useRef(documents);
    const onContentChangedRef = useRef(onContentChanged);
    useEffect(() => {
        documentsRef.current = documents;
        onContentChangedRef.current = onContentChanged;
    });

    const watchedKey = JSON.stringify(
        documents
            .filter((doc) => doc.word_session || opening[doc.id])
            .map((doc) => doc.id)
            .slice(0, 100),
    );

    useEffect(() => {
        const ids: string[] = JSON.parse(watchedKey);
        if (!ids.length) return;
        const controller = new AbortController();
        let running = false;
        let secondLook: ReturnType<typeof setTimeout> | undefined;
        const check = async () => {
            if (running || document.visibilityState === "hidden") return;
            running = true;
            try {
                const found = await getDocumentStatuses(ids, controller.signal);
                if (controller.signal.aborted) return;
                const latest = new Map(found.map((doc) => [doc.id, doc]));
                const changed = documentsRef.current.filter((doc) => {
                    const update = latest.get(doc.id);
                    return update && contentOf(update) !== contentOf(doc);
                });
                for (const doc of changed) invalidateDocxBytes(doc.id);
                setDocuments((previous) =>
                    previous.map((doc) => {
                        const update = latest.get(doc.id);
                        return update ? withUpdate(doc, update) : doc;
                    }),
                );
                for (const doc of changed) onContentChangedRef.current(doc.id);
                setOpening((previous) => {
                    const now = Date.now();
                    const kept = Object.entries(previous).filter(
                        ([id, until]) => until > now && !latest.get(id)?.word_session,
                    );
                    return kept.length === Object.keys(previous).length
                        ? previous
                        : Object.fromEntries(kept);
                });
            } catch {
                // Nobody asked for this look; the next one tries again.
            } finally {
                running = false;
            }
        };
        const returned = () => {
            void check();
            clearTimeout(secondLook);
            secondLook = setTimeout(() => void check(), SECOND_LOOK_MS);
        };
        const timer = setInterval(() => void check(), POLL_MS);
        window.addEventListener("focus", returned);
        document.addEventListener("visibilitychange", returned);
        return () => {
            controller.abort();
            clearInterval(timer);
            clearTimeout(secondLook);
            window.removeEventListener("focus", returned);
            document.removeEventListener("visibilitychange", returned);
        };
    }, [watchedKey, setDocuments]);

    const openInWord = useCallback(async (doc: Document, mode: WordEditMode) => {
        try {
            const session = await openWordSession(doc.id, mode);
            launchWord(session);
            if (session.editable)
                setOpening((previous) => ({
                    ...previous,
                    [doc.id]: Date.now() + OPENING_MS,
                }));
        } catch (error) {
            notifyError(error, { action: "open the document in Word" });
        }
    }, []);

    const cancelReservation = useCallback(
        async (doc: Document) => {
            try {
                await cancelWordSession(doc.id);
                setDocuments((previous) =>
                    previous.map((item) =>
                        item.id === doc.id ? { ...item, word_session: null } : item,
                    ),
                );
            } catch (error) {
                notifyError(error, { action: "cancel the reservation" });
            }
        },
        [setDocuments],
    );

    return { openInWord, cancelReservation };
}
