import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  checkProjectAccess: vi.fn(),
  isWorkspaceProviderAvailable: vi.fn(),
  loadWorkspaceGrant: vi.fn(),
  workspaceAccessToken: vi.fn(),
  fetchGmailRawMessage: vi.fn(),
  listGmailMessageSummaries: vi.fn(),
  uploadServerFilesToProject: vi.fn(),
  downloadGoogleDriveFileForImport: vi.fn(),
}));

vi.mock("../../../lib/access", () => ({
  checkProjectAccess: mocks.checkProjectAccess,
}));
vi.mock("../../../lib/integrations/googleWorkspaceAuth", async (original) => ({
  ...(await original<typeof import("../../../lib/integrations/googleWorkspaceAuth")>()),
  isWorkspaceProviderAvailable: mocks.isWorkspaceProviderAvailable,
  loadWorkspaceGrant: mocks.loadWorkspaceGrant,
  workspaceAccessToken: mocks.workspaceAccessToken,
}));
vi.mock("../../../lib/integrations/googleWorkspaceApi", () => ({
  fetchGmailRawMessage: mocks.fetchGmailRawMessage,
  listGmailMessageSummaries: mocks.listGmailMessageSummaries,
}));
vi.mock("../../../lib/integrations/googleDrive", () => ({
  downloadGoogleDriveFileForImport: mocks.downloadGoogleDriveFileForImport,
}));
vi.mock("../../uploads/uploads.service", () => ({
  uploadServerFilesToProject: mocks.uploadServerFilesToProject,
}));

import { GoogleWorkspaceError } from "../../../lib/integrations/googleWorkspaceAuth";
import { GoogleDriveUserError } from "../../../lib/integrations/googleDriveHttp";
import {
  emailFilename,
  importGmailMessages,
  importGoogleDriveFiles,
  listImportableGmailMessages,
} from "../imports.service";

const db = {} as never;
const base = {
  userId: "user-1",
  userEmail: "lawyer@example.cz",
  projectId: "77777777-7777-4777-8777-777777777777",
};

describe("emailFilename", () => {
  it("names the file after the subject, made safe", () => {
    expect(emailFilename("Re: Smlouva o dílo / připomínky")).toBe(
      "Re: Smlouva o dílo připomínky.eml",
    );
    expect(emailFilename("  \u0000  ")).toBe("Email.eml");
    expect(emailFilename("x".repeat(300))).toHaveLength(154);
  });
});

describe("email import", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.checkProjectAccess.mockResolvedValue({
      ok: true,
      project: { id: base.projectId, org_id: "org-1" },
    });
    mocks.isWorkspaceProviderAvailable.mockReturnValue(true);
    mocks.loadWorkspaceGrant.mockResolvedValue({ grant_id: "g" });
    mocks.workspaceAccessToken.mockResolvedValue("token");
  });

  it("uses the caller's Gmail in the project's workspace to list messages", async () => {
    mocks.listGmailMessageSummaries.mockResolvedValue({
      messages: [{ id: "m1" }],
      nextPageToken: "next",
    });
    const result = await listImportableGmailMessages(db, {
      ...base,
      query: "from:soud",
    });
    expect(result).toEqual({
      ok: true,
      data: { messages: [{ id: "m1" }], next_page_token: "next" },
    });
    expect(mocks.loadWorkspaceGrant).toHaveBeenCalledWith(
      db,
      { userId: "user-1", orgId: "org-1" },
      "gmail",
    );
    expect(mocks.listGmailMessageSummaries).toHaveBeenCalledWith("token", "from:soud", undefined);
  });

  it("says Gmail is not connected instead of failing", async () => {
    mocks.loadWorkspaceGrant.mockResolvedValue(null);
    const result = await listImportableGmailMessages(db, { ...base, query: "" });
    expect(result).toMatchObject({ ok: false, kind: "conflict", code: "gmail_not_connected" });
    expect(mocks.listGmailMessageSummaries).not.toHaveBeenCalled();
  });

  it("treats a project the caller cannot open as not found", async () => {
    mocks.checkProjectAccess.mockResolvedValue({ ok: false });
    const result = await importGmailMessages(db, {
      ...base,
      folderId: null,
      messageIds: ["m1"],
    });
    expect(result).toMatchObject({ ok: false, kind: "not_found" });
    expect(mocks.fetchGmailRawMessage).not.toHaveBeenCalled();
  });

  it("stores each message whole, once, through the upload protocol", async () => {
    mocks.fetchGmailRawMessage.mockImplementation(async (_token: string, id: string) => ({
      bytes: Buffer.from(`raw ${id}`),
      subject: id === "m1" ? "Rozsudek" : "",
    }));
    mocks.uploadServerFilesToProject.mockResolvedValue({
      ok: true,
      data: {
        session_id: "s",
        files: [
          { filename: "Rozsudek.eml", document_id: "d1" },
          { filename: "Email.eml", document_id: "d2" },
        ],
      },
    });
    const result = await importGmailMessages(db, {
      ...base,
      folderId: "88888888-8888-4888-8888-888888888888",
      messageIds: ["m1", "m2", "m1"],
    });
    expect(result).toEqual({
      ok: true,
      data: {
        files: [
          { filename: "Rozsudek.eml", document_id: "d1" },
          { filename: "Email.eml", document_id: "d2" },
        ],
      },
    });
    expect(mocks.fetchGmailRawMessage).toHaveBeenCalledTimes(2);
    expect(mocks.uploadServerFilesToProject).toHaveBeenCalledWith(db, {
      userId: "user-1",
      userEmail: "lawyer@example.cz",
      projectId: base.projectId,
      folderId: "88888888-8888-4888-8888-888888888888",
      files: [
        { filename: "Rozsudek.eml", bytes: Buffer.from("raw m1") },
        { filename: "Email.eml", bytes: Buffer.from("raw m2") },
      ],
    });
  });

  it("passes on a Google refusal the person can act on", async () => {
    mocks.fetchGmailRawMessage.mockRejectedValue(
      new GoogleWorkspaceError("Google rate limit reached. Try again later."),
    );
    const result = await importGmailMessages(db, {
      ...base,
      folderId: null,
      messageIds: ["m1"],
    });
    expect(result).toEqual({
      ok: false,
      kind: "conflict",
      detail: "Google rate limit reached. Try again later.",
      code: "gmail_request_failed",
    });
  });

  it("refuses an empty or oversized selection", async () => {
    await expect(
      importGmailMessages(db, { ...base, folderId: null, messageIds: [] }),
    ).resolves.toMatchObject({ ok: false, kind: "validation" });
    await expect(
      importGmailMessages(db, {
        ...base,
        folderId: null,
        messageIds: Array.from({ length: 21 }, (_, index) => `m${index}`),
      }),
    ).resolves.toMatchObject({ ok: false, kind: "validation" });
  });
});

describe("Google Drive import", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.checkProjectAccess.mockResolvedValue({
      ok: true,
      project: { id: base.projectId, org_id: null },
    });
  });

  it("downloads each picked file through the caller's own connection and stores it", async () => {
    mocks.downloadGoogleDriveFileForImport.mockImplementation(
      async (_owner: unknown, id: string) => ({
        filename: `${id}.docx`,
        bytes: Buffer.from(id),
      }),
    );
    mocks.uploadServerFilesToProject.mockResolvedValue({
      ok: true,
      data: { session_id: "s", files: [{ filename: "a.docx", document_id: "d1" }] },
    });
    const result = await importGoogleDriveFiles(db, {
      ...base,
      folderId: null,
      fileIds: ["a", "a"],
    });
    expect(result).toEqual({
      ok: true,
      data: { files: [{ filename: "a.docx", document_id: "d1" }] },
    });
    expect(mocks.downloadGoogleDriveFileForImport).toHaveBeenCalledOnce();
    expect(mocks.downloadGoogleDriveFileForImport).toHaveBeenCalledWith(
      { userId: "user-1", orgId: null },
      "a",
      db,
    );
    expect(mocks.uploadServerFilesToProject).toHaveBeenCalledWith(db, expect.objectContaining({
      files: [{ filename: "a.docx", bytes: Buffer.from("a") }],
    }));
  });

  it("says Drive is not connected when the workspace has no connection", async () => {
    const error = new GoogleDriveUserError("Connect Google Drive first.");
    error.code = "google_drive_auth_required";
    mocks.downloadGoogleDriveFileForImport.mockRejectedValue(error);
    const result = await importGoogleDriveFiles(db, {
      ...base,
      folderId: null,
      fileIds: ["a"],
    });
    expect(result).toMatchObject({
      ok: false,
      kind: "conflict",
      code: "google_drive_not_connected",
    });
    expect(mocks.uploadServerFilesToProject).not.toHaveBeenCalled();
  });

  it("passes on a refused file type in the person's words", async () => {
    mocks.downloadGoogleDriveFileForImport.mockRejectedValue(
      new GoogleDriveUserError('"photo.png" is not a type Mike can store (PDF, Word, Excel, PowerPoint or email).'),
    );
    const result = await importGoogleDriveFiles(db, {
      ...base,
      folderId: null,
      fileIds: ["a"],
    });
    expect(result).toMatchObject({
      ok: false,
      kind: "conflict",
      code: "google_drive_request_failed",
      detail: expect.stringContaining("photo.png"),
    });
  });

  it("treats a project the caller cannot open as not found", async () => {
    mocks.checkProjectAccess.mockResolvedValue({ ok: false });
    await expect(
      importGoogleDriveFiles(db, { ...base, folderId: null, fileIds: ["a"] }),
    ).resolves.toMatchObject({ ok: false, kind: "not_found" });
    expect(mocks.downloadGoogleDriveFileForImport).not.toHaveBeenCalled();
  });
});
