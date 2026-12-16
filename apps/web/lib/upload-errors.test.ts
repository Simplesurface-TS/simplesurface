import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiReplaceDocumentContent, apiUploadFile } from "./api";
import { UploadError, keepUploadable, uploadErrorLine } from "./upload-errors";
import { HOME_FILE_COPY } from "./home/home-copy";

const MB = 1024 * 1024;
const sized = (name: string, mb: number) => {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: mb * MB });
  return f;
};

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("uploads are checked before they are sent", () => {
  it("a file over 30 MB is not sent, and the error is the plain line naming it", async () => {
    const err = await apiUploadFile("w1", sized("big-report.pdf", 41), "t").catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.message).toBe("big-report.pdf is 41 MB. Files can be up to 30 MB.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a file of 30 MB goes", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: "d1" }) });
    await expect(apiUploadFile("w1", sized("ok.pdf", 30), "t")).resolves.toEqual({ id: "d1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a saved document over 30 MB is not sent either", async () => {
    const err = await apiReplaceDocumentContent(
      "w1",
      "d1",
      sized("deck.pptx", 35),
      "deck.pptx",
      "t"
    ).catch((e) => e);
    expect(err.message).toBe("deck.pptx is 35 MB. Files can be up to 30 MB.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a request that gets no response says to check the connection, not 'Failed to fetch'", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = await apiUploadFile("w1", sized("a.pdf", 1), "t").catch((e) => e);
    expect(err).toBeInstanceOf(UploadError);
    expect(err.message).toBe("Couldn't upload a.pdf. Check your connection and try again.");
  });

  it("a platform 413 is the too-big line", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 413, json: async () => ({}) });
    const err = await apiUploadFile("w1", sized("a.pdf", 1), "t").catch((e) => e);
    expect(err.message).toBe("a.pdf is 1 MB. Files can be up to 30 MB.");
  });
});

describe("batches and lines", () => {
  it("keepUploadable names each big file and returns the ones that fit", () => {
    const said: string[] = [];
    const fit = keepUploadable([sized("a.pdf", 5), sized("b.pdf", 31), sized("c.pdf", 40)], (l) =>
      said.push(l)
    );
    expect(fit.map((f) => f.name)).toEqual(["a.pdf"]);
    expect(said).toEqual([
      "b.pdf is 31 MB. Files can be up to 30 MB.",
      "c.pdf is 40 MB. Files can be up to 30 MB.",
    ]);
  });

  it("uploadErrorLine words a raw network error and a server size code plainly", () => {
    const f = sized("a.pdf", 33);
    expect(uploadErrorLine(new TypeError("Failed to fetch"), f)).toBe(
      "Couldn't upload a.pdf. Check your connection and try again."
    );
    expect(uploadErrorLine(new Error("file_exceeds_upload_limit"), f)).toBe(
      "a.pdf is 33 MB. Files can be up to 30 MB."
    );
  });

  it("the Home copy says 30 MB, never 50", () => {
    expect(HOME_FILE_COPY.tooBig("x.pdf")).not.toMatch(/50/);
    expect(HOME_FILE_COPY.offline("x.pdf")).toBe(
      "Couldn't upload x.pdf. Check your connection and try again."
    );
    expect(HOME_FILE_COPY.tooBig("x.pdf", 40 * MB)).toBe(
      "x.pdf is 40 MB. Files can be up to 30 MB."
    );
  });
});
