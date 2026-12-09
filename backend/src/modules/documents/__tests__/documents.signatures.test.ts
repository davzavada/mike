import { beforeEach, describe, expect, it, vi } from "vitest";
import { signedPdfBytes } from "../../../__tests__/helpers/signedPdfBytes";
import { tableDb } from "../../../__tests__/helpers/tableDb";

const mocks = vi.hoisted(() => ({
  downloadFileIfAvailable: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock("../../../lib/storage", () => ({
  downloadFileIfAvailable: mocks.downloadFileIfAvailable,
}));
vi.mock("../../../lib/observability/sentry", () => ({
  reportError: mocks.reportError,
}));

import { backfillVersionSignatures, recordVersionSignatures } from "../documents.signatures";

const arrayBuffer = (bytes: Buffer) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

const version = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  storage_path: `files/${id}.pdf`,
  file_type: "pdf",
  size_bytes: 1000,
  deleted_at: null,
  ...overrides,
});

describe("recordVersionSignatures", () => {
  beforeEach(() => vi.clearAllMocks());

  it("stores the counts of a signed PDF and says so", async () => {
    const store = tableDb({ document_version_signatures: [] });

    const stored = await recordVersionSignatures(
      store.db,
      "v1",
      signedPdfBytes(["adbe.pkcs7.detached", "ETSI.RFC3161"]),
    );

    expect(stored).toBe(true);
    expect(store.tables.document_version_signatures).toEqual([
      expect.objectContaining({ version_id: "v1", signature_count: 1, timestamp_count: 1 }),
    ]);
  });

  it("clears the row of a version whose new bytes carry no signature", async () => {
    const store = tableDb({
      document_version_signatures: [{ id: "row", version_id: "v1", signature_count: 1, timestamp_count: 0 }],
    });

    const stored = await recordVersionSignatures(store.db, "v1", Buffer.from("%PDF-1.7\n"));

    expect(stored).toBe(false);
    expect(store.tables.document_version_signatures).toEqual([]);
  });

  it("reports a failed write as a warning instead of failing its caller", async () => {
    const failure = { message: "relation does not exist", code: "42P01" };
    const db = {
      from: () => ({ upsert: async () => ({ error: failure }) }),
    };

    const stored = await recordVersionSignatures(db as never, "v1", signedPdfBytes(["ETSI.CAdES.detached"]));

    expect(stored).toBe(false);
    expect(mocks.reportError).toHaveBeenCalledWith(failure, {
      level: "warning",
      tags: { stage: "signature-count" },
    });
  });
});

describe("backfillVersionSignatures", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads every live PDF version once, page by page, and notes the signed ones", async () => {
    const signed = signedPdfBytes(["ETSI.CAdES.detached"]);
    const plain = Buffer.from("%PDF-1.7\n");
    const store = tableDb({
      document_versions: [
        version("a"),
        version("b"),
        version("c"),
        version("d", { file_type: "docx" }),
        version("e", { deleted_at: "2026-12-01T00:00:00Z" }),
        version("f", { storage_path: null }),
        version("g", { size_bytes: 200 * 1024 * 1024 }),
        version("h"),
      ],
      document_version_signatures: [],
    });
    mocks.downloadFileIfAvailable.mockImplementation(async (path: string) => {
      if (path === "files/a.pdf") return arrayBuffer(signed);
      if (path === "files/c.pdf") return null; // the object is gone
      return arrayBuffer(path === "files/h.pdf" ? signed : plain);
    });

    const result = await backfillVersionSignatures(store.db, { pageSize: 2 });

    expect(result).toEqual({ checked: 3, signed: 2 });
    expect(mocks.downloadFileIfAvailable.mock.calls.map(([path]) => path)).toEqual([
      "files/a.pdf",
      "files/b.pdf",
      "files/c.pdf",
      "files/h.pdf",
    ]);
    expect(
      store.tables.document_version_signatures.map((row) => row.version_id).sort(),
    ).toEqual(["a", "h"]);
  });

  it("stops on a failed read of the versions", async () => {
    const store = tableDb({ document_versions: [version("a")] }, { failSelects: ["document_versions"] });

    await expect(backfillVersionSignatures(store.db)).rejects.toMatchObject({
      message: "document_versions unavailable",
    });
  });
});
