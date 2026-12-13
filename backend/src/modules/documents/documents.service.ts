// Business logic + data-access for the documents module.
//
// These functions are the service layer behind documents.routes.ts. They take
// an explicit Supabase client (`db`) plus request-derived primitives, perform
// the storage / version / conversion orchestration, and RETURN values or
// typed error results. They never touch req/res — the thin route handlers map
// the results onto HTTP status codes, headers, and response bodies.
//
// This file is the module's stable facade: the implementation is decomposed
// into cohesive sibling files and re-exported here so importers never change.
//
//   documents.shared.ts    — shared types and helpers
//   documents.access.ts    — access guards + list/delete document
//   documents.download.ts  — display bytes, zip bundling, signed URLs, raw file
//   documents.versions.ts  — version lifecycle (list/create/rename/delete)
//   documents.edits.ts     — tracked-change ids + accept/reject edits
//   documents.trackedEdits.ts — apply tracked-change edits as a new version
//   documents.emailLinks.ts — an email and its attachments stored as documents
//   documents.drafts.ts    — assistant drafts: read, replace, save as new, discard
//   documents.signing.ts   — a document's PDF for signing, and its signed version
//   documents.lock.ts      — locking a document against changes
//
// Upload sessions own transport and destination authorization; version metadata
// creation, activation, replacement, copying, and cleanup use this facade.

export {
    getDocument,
    deleteDocument,
} from "./documents.access";

export { setDocumentLock } from "./documents.lock";
export type { DocumentLock } from "./documents.lock";

export {
    getDisplayableVersion,
    resolveZipExportDocuments,
    getDownloadUrl,
    getFileStreamSource,
} from "./documents.download";

export {
    listVersions,
    createVersionFromDocument,
    renameVersion,
    deleteVersion,
} from "./documents.versions";

export {
    resolveEdit,
} from "./documents.edits";

export {
    getDraft,
    replaceWithDraft,
    overwriteWithDraft,
    saveDraftAsNew,
    discardDraft,
} from "./documents.drafts";

export {
    applyTrackedEditsToDocument,
    loadCurrentVersionBytes,
} from "./documents.trackedEdits";

export { loadPdfForSigning, loadStoredPdf, saveSignedPdfVersion } from "./documents.signing";
export type { PdfForSigning, SignedVersion, StoredPdf } from "./documents.signing";

export { renameDocument } from "./documents.rename";
export { getEmailLinks } from "./documents.emailLinks";
export type { EmailLinks, EmailLinkedDocument } from "./documents.emailLinks";
export { deleteCollectionDocuments } from "./documents.cleanup";

export { handleDocumentPrecomputeText } from "./documents.textJobs";
export { handleConversionConvert, markConversionFailed } from "./documents.conversionJobs";
export { sweepStaleProcessingDocuments } from "./documents.maintenance";

export { createDocumentVersion } from "./documents.lifecycle";
export { handleDocumentCleanup } from "./documents.cleanupJobs";
export { copyDocumentVersionFiles } from "./documents.copyFiles";
export { captureInlineDocumentCleanup, completeInlineDocumentCleanup } from "./documents.cleanupJobs";
export { createDocumentVersions, activateDocumentVersion, updateDocumentVersion } from "./documents.lifecycle";

export { runConversionJob, setDocumentTerminalStatus } from "./documents.conversion";

export { handleDocumentExtractText, markDocumentTextFailed, backfillDocumentText } from "./documents.indexing";
export { backfillVersionSignatures, recordVersionSignatures } from "./documents.signatures";
export { findDocumentText, readStoredDocumentText, storedDocumentTextCurrent } from "./documents.textSearch";

export { getDocumentStatuses } from "./documents.status";

export { prepareDocumentReviewEdits, publishDocumentReview, discardUnpublishedReviewUpload, DocumentReviewRetryableError } from "./documents.reviewPublication";
