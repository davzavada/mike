// Facade of the word-editing module: editing a document in desktop Word
// straight from the browser, over WebDAV.

export {
    DOCUMENT_METHODS,
    FOLDER_METHODS,
    lockGranted,
    lockedError,
    multistatus,
    patchAccepted,
    patchedProperties,
    presentedLockTokens,
    requestedLock,
    requestedProperties,
} from "./wordEditing.dav";
export {
    cancelWordReservation,
    describeSession,
    isWordEditMode,
    lockSession,
    noteContentSeen,
    openInWord,
    readContent,
    refreshLock,
    resolveWordSession,
    saveFromWord,
    unlockSession,
    wordEditBaseUrl,
} from "./wordEditing.sessions";
export type { WordSession } from "./wordEditing.sessions";
