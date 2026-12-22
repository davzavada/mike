"use client";

import { useSyncExternalStore } from "react";
import { GlassCardUI } from "@mike/ui";
import { SettingsHeading } from "@/app/components/settings/SettingsHeading";
import { SettingsSelectRow } from "@/app/components/settings/SettingsSelectRow";
import {
    WORD_SAVE_OPTIONS,
    getWordSavePreference,
    saveWordSavePreference,
    subscribeWordSavePreference,
    type WordSavePreference,
} from "@/app/lib/wordSavePreference";

/**
 * Settings → Personalisation: what a double click on a Word document does.
 * The other way of saving stays in the document's right-click menu.
 */
export function WordDocumentsSection() {
    // The server render cannot see this browser's storage: it renders the
    // row's loading state, and the saved choice appears on hydration.
    const preference = useSyncExternalStore<WordSavePreference | null>(
        subscribeWordSavePreference,
        getWordSavePreference,
        () => null,
    );

    return (
        <section className="space-y-3">
            <SettingsHeading id="word-documents">Word documents</SettingsHeading>
            <GlassCardUI>
                <SettingsSelectRow
                    id="word-save"
                    label="Double click on a document"
                    options={[...WORD_SAVE_OPTIONS]}
                    value={preference}
                    onChange={(value) =>
                        saveWordSavePreference(value as WordSavePreference)
                    }
                />
            </GlassCardUI>
        </section>
    );
}
