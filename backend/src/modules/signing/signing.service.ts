// Signing PDF documents with a certificate the user uploads.
//
// This file is the module's facade: the implementation is split into topic
// files and re-exported here.
//
//   signing.settings.ts   — stored certificates, timestamp authority, style
//   signing.documents.ts  — sign or timestamp a stored document
//   signing.files.ts      — sign or timestamp a PDF that is not stored
//   signing.validation.ts — is each signature a file carries valid, and of what kind
//   signing.verify.ts     — what a signature proves from its own bytes
//   signing.trust.ts      — the EU trusted lists
//   signing.revocation.ts — asking an issuer whether a certificate is revoked
//   signing.pdf.ts        — the signature field as an incremental PDF update
//   signing.cms.ts        — the CMS SignedData a PAdES signature carries
//   signing.tsa.ts        — RFC 3161 timestamp requests
//   signing.pkcs12.ts     — opening a .p12 / .pfx file
//   signing.appearance.ts — the visible signature
//   signing.der.ts        — DER encoding helpers

export { MAX_SIGNATURE_NOTE_LENGTH } from "./signing.appearance";
export {
    MAX_PKCS12_BYTES,
    addCertificate,
    getSigningSettings,
    removeCertificate,
    saveSigningSettings,
    updateCertificate,
} from "./signing.settings";
export type {
    CertificateView,
    SigningSettingsPatch,
    SigningSettingsView,
} from "./signing.settings";

export {
    getDocumentPdfForSigning,
    getDocumentSigningState,
    previewAppearance,
    signDocument,
    testTimestampAuthority,
    timestampDocument,
    validateDocumentSignatures,
} from "./signing.documents";
export type {
    DocumentSignatureValidation,
    DocumentSigningState,
    SignDocumentInput,
    SignedDocumentResult,
    SigningOutput,
} from "./signing.documents";

export {
    MAX_UNSAVED_PDF_BYTES,
    signUnsavedPdf,
    timestampUnsavedPdf,
} from "./signing.files";
export type { SignedFileResult } from "./signing.files";
export type {
    SignatureLevel,
    SignatureValidation,
    TimestampValidation,
    ValidationReason,
    ValidationStatus,
} from "./signing.validation";
