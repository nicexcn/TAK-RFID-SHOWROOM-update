import { ALLOWED_IMAGE_MIME } from "./storage";

export interface RejectedPhoto {
  name: string;
  reason: string;
}

const PHOTO_MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

export const BULK_PHOTO_ACCEPT = [
  ...ALLOWED_IMAGE_MIME,
  ...Object.keys(PHOTO_MIME_BY_EXTENSION).map((extension) => `.${extension}`),
].join(",");

export function selectBulkPhotos(files: readonly File[]): { files: File[]; rejected: RejectedPhoto[] } {
  const accepted: File[] = [];
  const rejected: RejectedPhoto[] = [];
  for (const file of files) {
    if (ALLOWED_IMAGE_MIME.includes(file.type)) {
      accepted.push(file);
      continue;
    }
    if (!file.type || file.type === "application/octet-stream") {
      const extension = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase();
      const mime = extension && Object.prototype.hasOwnProperty.call(PHOTO_MIME_BY_EXTENSION, extension)
        ? PHOTO_MIME_BY_EXTENSION[extension]
        : undefined;
      if (mime) {
        // Both signing and storage upload read the normalized File's type.
        accepted.push(new File([file], file.name, { type: mime, lastModified: file.lastModified }));
        continue;
      }
    }
    rejected.push({
      name: file.name,
      reason: file.type && file.type !== "application/octet-stream"
        ? `Unsupported photo type (${file.type}). Allowed: PNG, JPEG, WebP, GIF.`
        : "Unknown photo type; use a .png, .jpg, .jpeg, .webp, or .gif extension.",
    });
  }
  return { files: accepted, rejected };
}

export function validateBulkPhoto(file: File): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    const finish = (error?: Error) => {
      clearTimeout(timeout);
      image.onload = null;
      image.onerror = null;
      image.src = "";
      URL.revokeObjectURL(url);
      if (error) reject(error);
      else resolve();
    };
    const timeout = setTimeout(() => finish(new Error("Photo decode timed out")), 10_000);
    image.onload = () => finish(image.naturalWidth > 0 && image.naturalHeight > 0
      ? undefined
      : new Error("Invalid or corrupt photo"));
    image.onerror = () => finish(new Error("Invalid or corrupt photo"));
    try {
      image.src = url;
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export interface BulkPhotoResult {
  added: number;
  products: number;
  failed: number;
  errors: string[];
}

interface PhotoGroup {
  productId: string;
  files: File[];
}

interface UploadedGroup {
  productId: string;
  urls: string[];
}

export async function uploadBulkPhotos(
  groups: readonly PhotoGroup[],
  upload: (file: File) => Promise<string>,
  attach: (groups: UploadedGroup[]) => Promise<BulkPhotoResult>,
  onProgress: (progress: { done: number; total: number }) => void,
): Promise<BulkPhotoResult> {
  const queue = groups.flatMap((group) => group.files);
  const total = queue.length;
  const urlByFile = new Map<File, string>();
  const errors: string[] = [];
  let done = 0;
  async function worker() {
    while (queue.length) {
      const file = queue.shift()!;
      try {
        await validateBulkPhoto(file);
        urlByFile.set(file, await upload(file));
      } catch (error) {
        errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        onProgress({ done: ++done, total });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, total) }, worker));

  const payload = groups.map((group) => ({
    productId: group.productId,
    urls: group.files.map((file) => urlByFile.get(file)).filter((url): url is string => Boolean(url)),
  })).filter((group) => group.urls.length > 0);
  if (!payload.length) return { added: 0, products: 0, failed: errors.length, errors };

  try {
    const result = await attach(payload);
    return { ...result, failed: result.failed + errors.length, errors: [...errors, ...result.errors] };
  } catch (error) {
    throw new Error([...errors, error instanceof Error ? error.message : String(error)].join("\n"));
  }
}
