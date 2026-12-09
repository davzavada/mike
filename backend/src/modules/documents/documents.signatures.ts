// Remembers that a PDF version carries electronic signatures, so the files
// list can mark it without opening the file.

import { countPdfSignatures } from "../../lib/pdfSignatures";
import { reportError } from "../../lib/observability/sentry";
import { downloadFileIfAvailable } from "../../lib/storage";
import type { Db } from "../../lib/supabase";

// The catch-up holds one file in memory at a time; larger ones wait for
// their next text extraction, which notes the signatures as well.
const BACKFILL_MAX_BYTES = 100 * 1024 * 1024;

/**
 * Counts the signatures in a version's bytes and stores the result: a row
 * for a version that carries any, no row for one that carries none (which
 * also clears the row of a version whose bytes were replaced).
 *
 * The mark is a convenience in a list. A failure to store it is reported and
 * swallowed, so it never fails the upload, the signing or the text
 * extraction it rides along with. Resolves to whether a row was stored.
 */
export async function recordVersionSignatures(
    db: Db,
    versionId: string,
    pdf: Uint8Array,
): Promise<boolean> {
    try {
        const counts = countPdfSignatures(pdf);
        const signed = counts.signatures + counts.timestamps > 0;
        const table = db.from("document_version_signatures");
        const { error } =
            signed
                ? await table.upsert(
                      {
                          version_id: versionId,
                          signature_count: counts.signatures,
                          timestamp_count: counts.timestamps,
                          checked_at: new Date().toISOString(),
                      },
                      { onConflict: "version_id" },
                  )
                : await table.delete().eq("version_id", versionId);
        if (error) throw error;
        return signed;
    } catch (error) {
        reportError(error, {
            level: "warning",
            tags: { stage: "signature-count" },
        });
        return false;
    }
}

/**
 * Notes the signatures of every stored PDF version, for the files that
 * arrived before uploads and text extraction began noting them. It reads
 * each file once and may be run again at any time.
 */
export async function backfillVersionSignatures(
    db: Db,
    options: { pageSize?: number } = {},
): Promise<{ checked: number; signed: number }> {
    const pageSize = options.pageSize ?? 200;
    let checked = 0;
    let signed = 0;
    let after: string | null = null;
    for (;;) {
        let query = db
            .from("document_versions")
            .select("id, storage_path, size_bytes")
            .eq("file_type", "pdf")
            .is("deleted_at", null)
            .not("storage_path", "is", null);
        if (after) query = query.gt("id", after);
        const { data, error } = await query.order("id").limit(pageSize);
        if (error) throw error;
        const versions = (data ?? []) as Array<{
            id: string;
            storage_path: string;
            size_bytes: number | null;
        }>;
        for (const version of versions) {
            if ((version.size_bytes ?? 0) > BACKFILL_MAX_BYTES) continue;
            const bytes = await downloadFileIfAvailable(version.storage_path);
            if (!bytes) continue;
            checked += 1;
            if (await recordVersionSignatures(db, version.id, new Uint8Array(bytes))) {
                signed += 1;
            }
        }
        if (versions.length < pageSize) return { checked, signed };
        after = versions[versions.length - 1].id;
    }
}
