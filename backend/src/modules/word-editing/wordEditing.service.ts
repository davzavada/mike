// Facade of the word-editing module: editing a document in desktop Word
// straight from the browser, over WebDAV.

export {
    DOCUMENT_METHODS,
    FOLDER_METHODS,
    LOCK_SECONDS,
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
    DOCX_TYPE,
    MAX_TRIAL_BYTES,
    isTrialToken,
    trialEnabled,
    wordEditTrial,
} from "./wordEditing.trial";
export { trialPage } from "./wordEditing.trialPage";
