import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectBulkPhotos, uploadBulkPhotos, validateBulkPhoto } from "./bulkImageImport";
import { matchBulkImages } from "./bulkImageMatch";

function photo(name = "PC.jpg", type = "image/jpeg") {
  return new File(["photo bytes"], name, { type, lastModified: 123 });
}

let autoLoad: boolean;
let images: MockImage[];
let activeImages: number;
let peakImages: number;

class MockImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth = 100;
  naturalHeight = 100;
  private source = "";

  constructor() {
    images.push(this);
  }

  get src() { return this.source; }
  set src(value: string) {
    if (value && !this.source) {
      activeImages++;
      peakImages = Math.max(peakImages, activeImages);
    } else if (!value && this.source) {
      activeImages--;
    }
    this.source = value;
    if (value && autoLoad) queueMicrotask(() => this.onload?.());
  }
}

beforeEach(() => {
  autoLoad = true;
  images = [];
  activeImages = 0;
  peakImages = 0;
  vi.stubGlobal("Image", MockImage);
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:photo-${images.length}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("validateBulkPhoto", () => {
  it("releases the image, URL, handlers, and timer after decoding", async () => {
    vi.useFakeTimers();
    await validateBulkPhoto(photo());
    expect(images[0].src).toBe("");
    expect(images[0].onload).toBeNull();
    expect(images[0].onerror).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:photo-1");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects corrupt bytes and cleans up", async () => {
    autoLoad = false;
    const validation = validateBulkPhoto(photo("corrupt.png", "image/png"));
    const rejected = expect(validation).rejects.toThrow("Invalid or corrupt photo");
    images[0].onerror?.();
    await rejected;
    expect(images[0].src).toBe("");
    expect(images[0].onload).toBeNull();
    expect(images[0].onerror).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it("rejects an image with no decoded dimensions", async () => {
    autoLoad = false;
    const validation = validateBulkPhoto(photo());
    const rejected = expect(validation).rejects.toThrow("Invalid or corrupt photo");
    images[0].naturalWidth = 0;
    images[0].onload?.();
    await rejected;
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it("times out a stalled decode and releases its resources", async () => {
    vi.useFakeTimers();
    autoLoad = false;
    const validation = validateBulkPhoto(photo());
    const rejected = expect(validation).rejects.toThrow("Photo decode timed out");
    await vi.advanceTimersByTimeAsync(10_000);
    await rejected;
    expect(images[0].src).toBe("");
    expect(images[0].onload).toBeNull();
    expect(images[0].onerror).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("selectBulkPhotos", () => {
  it.each(["image/png", "image/jpeg", "image/webp", "image/gif"])("accepts %s without wrapping", (type) => {
    const file = photo("PC", type);
    expect(selectBulkPhotos([file])).toEqual({ files: [file], rejected: [] });
    expect(selectBulkPhotos([file]).files[0]).toBe(file);
  });

  it.each(["", "application/octet-stream"])("normalizes %s from recognized extensions only", async (type) => {
    for (const [extension, mime] of [["PNG", "image/png"], ["JPG", "image/jpeg"], ["jpeg", "image/jpeg"], ["webp", "image/webp"], ["gif", "image/gif"]]) {
      const file = photo(`PC.${extension}`, type);
      const { files, rejected } = selectBulkPhotos([file]);
      expect(rejected).toEqual([]);
      expect(files[0]).not.toBe(file);
      expect(files[0].type).toBe(mime);
      expect(files[0].name).toBe(file.name);
      expect(files[0].lastModified).toBe(file.lastModified);
      expect(await files[0].text()).toBe(await file.text());
    }
  });

  it.each(["image/avif", "image/svg+xml", "image/heic", "video/mp4", "video/webm", "text/plain"])("rejects explicit %s even with a jpg extension", (type) => {
    const selection = selectBulkPhotos([photo("PC.jpg", type)]);
    expect(selection.files).toEqual([]);
    expect(selection.rejected).toEqual([{ name: "PC.jpg", reason: expect.stringContaining(type) }]);
  });

  it.each(["", "application/octet-stream"])("rejects unknown extensions for %s", (type) => {
    const selection = selectBulkPhotos([photo("PC.avif", type), photo("PC", type)]);
    expect(selection.files).toEqual([]);
    expect(selection.rejected.map((file) => file.reason)).toEqual([
      expect.stringContaining("Unknown photo type"), expect.stringContaining("Unknown photo type"),
    ]);
  });

  it("keeps unmatched photos distinct from rejected files without guessing brands", () => {
    const selection = selectBulkPhotos([
      photo(), photo("unknown.jpg"), photo("TAK-PC.jpg"), photo("notes.txt", "text/plain"),
    ]);
    const matches = matchBulkImages(selection.files, [{ productCode: "PC" }]);
    expect(matches.matched).toHaveLength(1);
    expect(matches.unmatched).toEqual(["unknown.jpg", "TAK-PC.jpg"]);
    expect(selection.rejected).toEqual([{ name: "notes.txt", reason: expect.stringContaining("text/plain") }]);
  });
});

describe("uploadBulkPhotos", () => {
  it("never uploads or attaches an all-corrupt batch and reports every failed file", async () => {
    autoLoad = false;
    const files = [photo("corrupt.png", "image/png"), photo("PC-2.jpg")];
    const upload = vi.fn();
    const attach = vi.fn();
    const progress = vi.fn();
    const result = uploadBulkPhotos([{ productId: "p", files }], upload, attach, progress);
    images.forEach((image) => image.onerror?.());
    expect(await result).toEqual({
      added: 0, products: 0, failed: 2,
      errors: ["corrupt.png: Invalid or corrupt photo", "PC-2.jpg: Invalid or corrupt photo"],
    });
    expect(upload).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(progress).toHaveBeenLastCalledWith({ done: 2, total: 2 });
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("attaches only decodable files in a mixed batch", async () => {
    autoLoad = false;
    const files = [photo("corrupt.png", "image/png"), photo()];
    const upload = vi.fn().mockResolvedValue("valid-url");
    const attach = vi.fn().mockResolvedValue({ added: 1, products: 1, failed: 0, errors: [] });
    const result = uploadBulkPhotos([{ productId: "p", files }], upload, attach, vi.fn());
    images[0].onerror?.();
    images[1].onload?.();
    expect(await result).toEqual({
      added: 1, products: 1, failed: 1, errors: ["corrupt.png: Invalid or corrupt photo"],
    });
    expect(upload).toHaveBeenCalledExactlyOnceWith(files[1]);
    expect(attach).toHaveBeenCalledExactlyOnceWith([{ productId: "p", urls: ["valid-url"] }]);
  });

  it("bounds decoding and uploading to four workers for 877 files", async () => {
    const files = Array.from({ length: 877 }, (_, index) => photo(`PC-${index}.jpg`));
    let activeUploads = 0;
    let peakUploads = 0;
    const pending: (() => void)[] = [];
    const upload = vi.fn(async () => {
      activeUploads++;
      peakUploads = Math.max(peakUploads, activeUploads);
      await new Promise<void>((resolve) => { pending.push(resolve); });
      activeUploads--;
      return "url";
    });
    const attach = vi.fn().mockResolvedValue({ added: 877, products: 1, failed: 0, errors: [] });
    const result = uploadBulkPhotos([{ productId: "p", files }], upload, attach, vi.fn());
    expect(images).toHaveLength(4);
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(4));
    expect(images).toHaveLength(4);
    while (upload.mock.calls.length < files.length || activeUploads > 0) {
      pending.splice(0).forEach((resolve) => resolve());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect((await result).failed).toBe(0);
    expect(peakImages).toBe(4);
    expect(peakUploads).toBe(4);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(877);
  });

  it("skips attachment when every upload fails and retains per-file errors", async () => {
    const upload = vi.fn().mockRejectedValue(new Error("Storage unavailable"));
    const attach = vi.fn();
    const progress = vi.fn();
    const result = await uploadBulkPhotos([{ productId: "p", files: [photo(), photo("PC-2.jpg")] }], upload, attach, progress);
    expect(attach).not.toHaveBeenCalled();
    expect(result).toEqual({ added: 0, products: 0, failed: 2, errors: ["PC.jpg: Storage unavailable", "PC-2.jpg: Storage unavailable"] });
    expect(progress).toHaveBeenLastCalledWith({ done: 2, total: 2 });
  });

  it("skips empty batches", async () => {
    const upload = vi.fn();
    const attach = vi.fn();
    expect(await uploadBulkPhotos([], upload, attach, vi.fn())).toEqual({ added: 0, products: 0, failed: 0, errors: [] });
    expect(upload).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it("attaches successful URLs in group order regardless of upload completion order", async () => {
    const files = [photo(), photo("PC-2.jpg"), photo("PC-3.jpg"), photo("OTHER.jpg")];
    let resolveCover!: (url: string) => void;
    const upload = vi.fn(async (file: File) => {
      if (file === files[0]) return new Promise<string>((resolve) => { resolveCover = resolve; });
      if (file === files[1] || file === files[3]) throw new Error("Rejected");
      resolveCover("cover-url");
      return "third-url";
    });
    const attach = vi.fn().mockResolvedValue({ added: 2, products: 1, failed: 0, errors: [] });
    const result = await uploadBulkPhotos([
      { productId: "p", files: files.slice(0, 3) }, { productId: "other", files: [files[3]] },
    ], upload, attach, vi.fn());
    expect(attach).toHaveBeenCalledExactlyOnceWith([{ productId: "p", urls: ["cover-url", "third-url"] }]);
    expect(result).toEqual({ added: 2, products: 1, failed: 2, errors: ["PC-2.jpg: Rejected", "OTHER.jpg: Rejected"] });
  });

  it("passes normalized Files unchanged to the upload function", async () => {
    const { files } = selectBulkPhotos([photo("PC.JPG", "application/octet-stream")]);
    const upload = vi.fn().mockResolvedValue("image-url");
    const attach = vi.fn().mockResolvedValue({ added: 1, products: 1, failed: 0, errors: [] });
    await uploadBulkPhotos([{ productId: "p", files }], upload, attach, vi.fn());
    expect(upload.mock.calls[0][0]).toBe(files[0]);
    expect(upload.mock.calls[0][0].type).toBe("image/jpeg");
  });

  it("combines attachment failures with prior upload errors", async () => {
    const upload = vi.fn().mockRejectedValueOnce(new Error("Upload rejected")).mockResolvedValue("url");
    const attach = vi.fn().mockRejectedValue(new Error("Attach rejected"));
    await expect(uploadBulkPhotos([{ productId: "p", files: [photo(), photo("PC-2.jpg")] }], upload, attach, vi.fn()))
      .rejects.toThrow("PC.jpg: Upload rejected\nAttach rejected");
  });

  it("combines server attachment errors with upload errors", async () => {
    const upload = vi.fn().mockRejectedValueOnce("Upload rejected").mockResolvedValue("url");
    const attach = vi.fn().mockResolvedValue({ added: 0, products: 0, failed: 1, errors: ["Unknown product"] });
    expect(await uploadBulkPhotos([{ productId: "p", files: [photo(), photo("PC-2.jpg")] }], upload, attach, vi.fn()))
      .toEqual({ added: 0, products: 0, failed: 2, errors: ["PC.jpg: Upload rejected", "Unknown product"] });
  });
});
